/**
 * completionHardening.test.ts — Four properties of the B3 completion record that the first
 * version got wrong (review of PR 93). Each test fails if its fix is removed.
 *
 *   1. A launch WAITS for the owed-grade retry (up to a limit). On Lambda a retry left running
 *      after the response is sent can be frozen or dropped, so "fire and forget" is not enough.
 *   2. The learner key never leaves the server: not in the admin list, not in the logs.
 *      `recordRef` (a per-record hash) stands in for it.
 *   3. The lifecycle test activity's reset deletes the test activity's completion record (and
 *      only that), and repost updates it.
 *   (4. Reading every page of the pending-grades scan is in completionDbPagination.test.ts.)
 *   5. Canvas's 422 (the person is not a student in the course, such as an instructor testing)
 *      is final: the record stops owing a grade, is never retried, and leaves the admin list.
 *      Other failures, and a 422 from the token step, stay failed and are retried.
 *
 * Runs against the JSON-file store. No AWS, no Canvas.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const grade = vi.hoisted(() => ({ post: vi.fn(async (_s: any, _score: number) => {}) }));
const badge = vi.hoisted(() => ({ issue: vi.fn(async (_s: any) => {}) }));
vi.mock('../services/grade/gradeService', () => ({ postGradeToCanvas: grade.post }));
vi.mock('../services/badge/badgeService',  () => ({ issueBadge: badge.issue }));

process.env.USE_LOCAL_DB         = 'true';
process.env.NODE_ENV             = 'production';
process.env.SESSION_JWT_SECRET   = 'completion-hardening-test-secret';
process.env.CAP_LOCAL_DB_FILE    = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'cap-completion-hardening-')), 'db.json');
process.env.CANVAS_MODE          = 'live';
process.env.GRADE_RETRY_WAIT_MS  = '200';     // read when the service loads: keeps the "slow Canvas" test quick

const REAL = 'sim-sales-process';
const TEST = 'lifecycle-test';

let api: {
  createSession: (ctx: any) => Promise<{ sessionToken: string }>;
  sessionDb: typeof import('../db/sessionDb')['sessionDb'];
  completionDb: typeof import('../db/completionDb')['completionDb'];
  finishSession: typeof import('../services/orchestrator/orchestratorService')['finishSession'];
  completion: typeof import('../services/grade/completionService');
  performTestAction: typeof import('../services/test/testActivityService')['performTestAction'];
};

beforeAll(async () => {
  await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  seedLocalStore();
  const orchestrator = await import('../services/orchestrator/orchestratorService');
  api = {
    createSession: orchestrator.createSession as any,
    sessionDb: (await import('../db/sessionDb')).sessionDb,
    completionDb: (await import('../db/completionDb')).completionDb,
    finishSession: orchestrator.finishSession,
    completion: await import('../services/grade/completionService'),
    performTestAction: (await import('../services/test/testActivityService')).performTestAction,
  };
});

beforeEach(() => {
  process.env.CAP_MODE = 'test';
  grade.post.mockReset().mockResolvedValue(undefined);
  badge.issue.mockReset().mockResolvedValue(undefined);
});

const payload = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

let counter = 0;
const launch = async (learner: string, moduleId = REAL) => {
  const { sessionToken } = await api.createSession({
    canvasUuid: learner, ltiContextId: 'ctx-1', ltiResourceLinkId: 'link-1',
    agsEndpoint: 'https://canvas.example.test/lineitem/1',
    lisResultSourcedId: 'lis-1', ltiSub: 'sub-1', moduleId,
    returnUrl: 'https://canvas.example.test/return',
  });
  return { token: sessionToken, claims: payload(sessionToken) };
};
const sessionOf = async (claims: any) => await api.sessionDb.getSession(claims.sessionId) as any;
const record = (learner: string, moduleId = REAL) => api.completionDb.get(learner, moduleId) as Promise<any>;
const failPost = (status = 503) => Object.assign(new Error('down'), { isAxiosError: true, response: { status, data: 'x' } });

/** Everything the logger printed while `work` ran. */
async function captureLogs(work: () => Promise<void>): Promise<string> {
  const lines: unknown[][] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...a) => { lines.push(a); });
  try { await work(); } finally { spy.mockRestore(); }
  return JSON.stringify(lines);
}

describe('1. a launch waits for the owed-grade retry', () => {
  it('has the retry finished by the time the launch returns', async () => {
    const learner = `ch-wait-${++counter}`;
    const first = await launch(learner);
    grade.post.mockRejectedValueOnce(failPost());
    await api.finishSession(await sessionOf(first.claims), true);
    expect((await record(learner)).gradeState).toBe('failed');

    grade.post.mockReset().mockImplementation(() => new Promise<void>(r => setTimeout(r, 60)));   // a slowish Canvas
    await launch(learner);
    // No polling: if the launch had not waited, this would still say "failed".
    expect((await record(learner)).gradeState).toBe('posted');
  });

  it('does not hold the launch up for a Canvas that never answers', async () => {
    const learner = `ch-hang-${++counter}`;
    const first = await launch(learner);
    grade.post.mockRejectedValueOnce(failPost());
    await api.finishSession(await sessionOf(first.claims), true);

    grade.post.mockReset().mockImplementation(() => new Promise<void>(() => { /* never settles */ }));
    const started = Date.now();
    await launch(learner);
    expect(Date.now() - started).toBeLessThan(3000);          // the wait is capped (200 ms here)
    expect((await record(learner)).gradeState).toBe('failed');   // still owed, tried again next launch
  });
});

describe('2. the learner key never leaves the server', () => {
  it('is not in the admin list, which carries a recordRef instead', async () => {
    const learner = `ch-key-${++counter}`;
    const { claims } = await launch(learner);
    grade.post.mockRejectedValueOnce(failPost());
    await api.finishSession(await sessionOf(claims), true);   // a pass whose post fails

    const list = await api.completion.listPendingGrades();
    const mine = list.find((r: any) => r.recordRef === api.completion.recordRef(learner, REAL)) as any;
    expect(mine).toBeTruthy();
    expect(mine.recordRef).toMatch(/^[0-9a-f]{12}$/);
    const printed = JSON.stringify(list);
    expect(printed).not.toContain(learner);                       // the key itself
    expect(printed).not.toContain('sub-1');                       // the raw sub
    expect(printed).not.toContain('canvas.example.test');         // the line item and return addresses
  });

  it('is not in the retry log lines either', async () => {
    const learner = `ch-log-${++counter}`;
    const { claims } = await launch(learner);
    grade.post.mockRejectedValueOnce(failPost());
    await api.finishSession(await sessionOf(claims), true);   // a pass whose post fails

    const logged = await captureLogs(async () => {
      grade.post.mockRejectedValueOnce(failPost(502));
      await api.completion.retryAllPendingGrades();      // a failed retry
      grade.post.mockResolvedValue(undefined);
      await api.completion.retryAllPendingGrades();      // then a successful one
    });
    expect(logged).toContain('GRADE_RETRY');
    expect(logged).toContain(api.completion.recordRef(learner, REAL));
    expect(logged).not.toContain(learner);
  });

  it('gives a different reference for the same learner in another activity', () => {
    const a = api.completion.recordRef('learner-x', REAL);
    expect(a).toBe(api.completion.recordRef('learner-x', REAL));
    expect(a).not.toBe(api.completion.recordRef('learner-x', 'another-activity'));
    expect(a).not.toBe(api.completion.recordRef('learner-y', REAL));
  });
});

describe('3. the lifecycle test activity and the completion record', () => {
  it('writes the record on pass, and reset deletes it even after the session has ended', async () => {
    const learner = `ch-reset-${++counter}`;
    const { claims } = await launch(learner, TEST);
    await api.performTestAction(claims, 'pass');
    expect(await sessionOf(claims)).toBeFalsy();                       // a good post ends the session
    expect((await record(learner, TEST)).gradeState).toBe('posted');

    await api.performTestAction(claims, 'reset');                      // no session left: the token still names the learner
    expect(await record(learner, TEST)).toBeNull();
  });

  it('reset deletes the test activity\'s record only, never a real activity\'s', async () => {
    const learner = `ch-only-${++counter}`;
    const real = await launch(learner, REAL);
    await api.finishSession(await sessionOf(real.claims), true);
    const test = await launch(learner, TEST);
    await api.performTestAction(test.claims, 'pass');

    await api.performTestAction(test.claims, 'reset');
    expect(await record(learner, TEST)).toBeNull();
    expect((await record(learner, REAL)).gradeState).toBe('posted');   // untouched
  });

  it('repost updates the record: failed, then posted with the attempts counted', async () => {
    const learner = `ch-repost-${++counter}`;
    const { claims } = await launch(learner, TEST);
    grade.post.mockRejectedValueOnce(failPost());
    const out = await api.performTestAction(claims, 'pass');
    expect(out.gradePosted).toBe(false);
    expect(await record(learner, TEST)).toMatchObject({ gradeState: 'failed', gradePostAttempts: 1 });

    const again = await api.performTestAction(claims, 'repost');
    expect(again.gradePosted).toBe(true);
    expect(await record(learner, TEST)).toMatchObject({ gradeState: 'posted', gradePostAttempts: 2 });
  });
});

describe('5. a grade Canvas will never accept (422) is not retried', () => {
  it('marks a 422 on the first post not gradable, scrubs the posting fields, and never retries it', async () => {
    const learner = `ch-422-${++counter}`;
    const first = await launch(learner);
    grade.post.mockRejectedValueOnce(failPost(422));
    await api.finishSession(await sessionOf(first.claims), true);
    const r = await record(learner);
    expect(r.gradeState).toBe('none');
    expect(r.gradeLastReason).toBe('not_gradable');
    expect(r.posting?.ltiSub).toBeUndefined();
    expect(r.posting?.lineItemUrl).toBeUndefined();

    grade.post.mockClear();
    await launch(learner);                                     // a relaunch retries owed grades only
    expect(grade.post).not.toHaveBeenCalled();
    const listed = (await api.completion.listPendingGrades()).map((x: any) => x.recordRef);
    expect(listed).not.toContain(api.completion.recordRef(learner, REAL));
  });

  it('marks a 422 on a retry not gradable too', async () => {
    const learner = `ch-422r-${++counter}`;
    const first = await launch(learner);
    grade.post.mockRejectedValueOnce(failPost(503));
    await api.finishSession(await sessionOf(first.claims), true);
    expect((await record(learner)).gradeState).toBe('failed');

    grade.post.mockReset().mockRejectedValueOnce(failPost(422));
    await launch(learner);                                     // the relaunch retries and gets 422
    const r = await record(learner);
    expect(r.gradeState).toBe('none');
    expect(r.gradeLastReason).toBe('not_gradable');
    grade.post.mockClear();
    await launch(learner);
    expect(grade.post).not.toHaveBeenCalled();
  });

  it('keeps other failures, and a 422 from the token step, as failed and retryable', async () => {
    expect(api.completion.isNotGradable({ step: 'post', status: 422 })).toBe(true);
    expect(api.completion.isNotGradable({ step: 'request', status: 422 })).toBe(true);
    expect(api.completion.isNotGradable({ step: 'token', status: 422 })).toBe(false);
    expect(api.completion.isNotGradable({ step: 'post', status: 400 })).toBe(false);
    expect(api.completion.isNotGradable({ step: 'post', status: 503 })).toBe(false);
    expect(api.completion.isNotGradable({ step: 'post' })).toBe(false);
  });
});
