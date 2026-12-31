/**
 * completionRecord.test.ts — The B3 completion record and retry queue
 * (docs/decisions/2026-11-launch-and-grade-return.md §9).
 *
 * Guarantees:
 *   1. Every launch writes/refreshes an in-progress record with the posting
 *      fields (line item address, raw sub, context id, return URL).
 *   2. A completion writes the record as pending BEFORE the post is attempted,
 *      then marks it posted on success — and the session is still deleted.
 *   3. A failed post leaves the record failed with a reason code and an
 *      incremented attempt count; the session is still deleted.
 *   4. A launch with no line item item (course-navigation placement) records
 *      gradeState 'none' — nothing to post is not an error.
 *   5. The next launch retries an owed grade in the background and marks it
 *      posted; a posted record is never retried.
 *   6. The admin retry posts every owed grade once; the admin list never
 *      returns the posting fields.
 *
 * Runs on an ephemeral port against the JSON-file store. No AWS, no Canvas.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';

const grade = vi.hoisted(() => ({ post: vi.fn(async (_s: any, _score: number) => {}) }));
const badge = vi.hoisted(() => ({ issue: vi.fn(async (_s: any) => {}) }));
vi.mock('../services/grade/gradeService', () => ({ postGradeToCanvas: grade.post }));
vi.mock('../services/badge/badgeService',  () => ({ issueBadge: badge.issue }));

process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';
process.env.SESSION_JWT_SECRET = 'completion-record-test-secret';
process.env.CAP_LOCAL_DB_FILE  = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'cap-completion-test-')), 'db.json');
process.env.CANVAS_MODE        = 'live';

const MODULE = 'sim-sales-process';

let server: Server;
let base: string;
let api: {
  createSession: (ctx: any) => Promise<{ sessionToken: string }>;
  sessionDb: typeof import('../db/sessionDb')['sessionDb'];
  completionDb: typeof import('../db/completionDb')['completionDb'];
  finishSession: typeof import('../services/orchestrator/orchestratorService')['finishSession'];
  retryAllPendingGrades: typeof import('../services/grade/completionService')['retryAllPendingGrades'];
  listPendingGrades: typeof import('../services/grade/completionService')['listPendingGrades'];
  recordRef: typeof import('../services/grade/completionService')['recordRef'];
  issueSessionToken: (p: any) => Promise<string>;
  issueAdminToken: (email: string) => Promise<string>;
};

beforeAll(async () => {
  const { app }             = await import('../app');
  const { seedLocalStore }  = await import('../db/localStore');
  const { sessionDb }       = await import('../db/sessionDb');
  const { completionDb }    = await import('../db/completionDb');
  const orchestrator        = await import('../services/orchestrator/orchestratorService');
  const completion          = await import('../services/grade/completionService');
  const { issueSessionToken } = await import('../services/identity/sessionToken');
  const { issueAdminToken }   = await import('../services/identity/adminToken');
  seedLocalStore();
  api = {
    createSession: orchestrator.createSession as any, sessionDb, completionDb,
    finishSession: orchestrator.finishSession,
    retryAllPendingGrades: completion.retryAllPendingGrades,
    listPendingGrades: completion.listPendingGrades,
    recordRef: completion.recordRef,
    issueSessionToken, issueAdminToken,
  };
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(() => { server?.close(); });

beforeEach(() => {
  grade.post.mockReset().mockResolvedValue(undefined);
  badge.issue.mockReset().mockResolvedValue(undefined);
});

let counter = 0;
const launch = async (learner: string, over: Record<string, unknown> = {}) => {
  const { sessionToken } = await api.createSession({
    canvasUuid: learner, ltiContextId: 'ctx-1', ltiResourceLinkId: 'link-1',
    agsEndpoint: 'https://canvas.example.test/lineitem/1',
    lisResultSourcedId: 'lis-1', ltiSub: 'sub-1', moduleId: MODULE,
    returnUrl: 'https://canvas.example.test/return',
    ...over,
  });
  return sessionToken;
};

const record = (learner: string) =>
  api.completionDb.get(learner, MODULE) as Promise<any>;

/** The launch retry is fire-and-forget — poll until it lands. */
const waitFor = async (fn: () => Promise<boolean>, ms = 3000) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error('waitFor timed out');
};

describe('launch records', () => {
  it('writes an in-progress record with the posting fields', async () => {
    const learner = `cr-launch-${++counter}`;
    await launch(learner);
    const rec = await record(learner);
    expect(rec.status).toBe('in_progress');
    expect(rec.attemptCount).toBe(1);
    expect(rec.posting).toMatchObject({
      lineItemUrl: 'https://canvas.example.test/lineitem/1',
      ltiSub: 'sub-1', ltiContextId: 'ctx-1',
      returnUrl: 'https://canvas.example.test/return',
    });
    expect(rec.ttl).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });
});

describe('completion records', () => {
  it('marks posted on success and still deletes the session', async () => {
    const learner = `cr-pass-${++counter}`;
    const token = await launch(learner);
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    const session = await api.sessionDb.getSession(sessionId) as any;

    const out = await api.finishSession(session, true);
    expect(out.gradePosted).toBe(true);
    expect(await api.sessionDb.getSession(sessionId)).toBeFalsy();

    const rec = await record(learner);
    expect(rec.status).toBe('completed');
    expect(rec.gradeState).toBe('posted');
    expect(rec.gradePostAttempts).toBe(1);
    expect(rec.gradePostedAt).toBeTruthy();
    expect(rec.lastResult).toEqual({ score: 1, badgeAwarded: true });
    // Posted is terminal — the posting secrets were scrubbed (see the
    // 'scrubbing and status' describe for the dedicated checks).
    expect(rec.posting?.lineItemUrl).toBeUndefined();
  });

  it('leaves a retryable failed record when the post fails, and deletes the session', async () => {
    const learner = `cr-fail-${++counter}`;
    const token = await launch(learner);
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    const session = await api.sessionDb.getSession(sessionId) as any;

    grade.post.mockRejectedValue(Object.assign(new Error('boom'), {
      isAxiosError: true, response: { status: 503, data: 'upstream' },
    }));
    const out = await api.finishSession(session, true);   // a pass whose post fails
    expect(out.gradePosted).toBe(false);
    expect(await api.sessionDb.getSession(sessionId)).toBeFalsy();   // session still destroyed

    const rec = await record(learner);
    expect(rec.status).toBe('completed');
    expect(rec.gradeState).toBe('failed');
    expect(rec.gradePostAttempts).toBe(1);
    expect(rec.gradeLastReason).toMatch(/503/);
    expect(rec.lastResult.score).toBe(1);
  });

  it('a failed attempt posts nothing and records not_passed, not a failed post', async () => {
    // Decided (Kent, 2026-12-15): only a pass posts 1.0. A learner who did not
    // pass has nothing owed — the record says why, and the admin list stays clean.
    const learner = `cr-notpassed-${++counter}`;
    const token = await launch(learner);
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    const session = await api.sessionDb.getSession(sessionId) as any;

    const out = await api.finishSession(session, false);
    expect(out.gradePosted).toBe(false);
    expect(grade.post).not.toHaveBeenCalled();
    expect(await api.sessionDb.getSession(sessionId)).toBeFalsy();

    const rec = await record(learner);
    expect(rec.status).toBe('completed');
    expect(rec.gradeState).toBe('none');
    expect(rec.gradeLastReason).toBe('not_passed');
    expect(rec.lastResult).toEqual({ score: 0, badgeAwarded: false });
    // Nothing owed — the posting secrets were scrubbed, and the admin list is empty.
    expect(rec.posting?.ltiSub).toBeUndefined();
    const pending = await api.listPendingGrades();
    expect(pending.find((r: any) => r.recordRef === api.recordRef(learner, MODULE))).toBeUndefined();
  });

  it('records gradeState none when the launch carried no line item', async () => {
    const learner = `cr-noline-${++counter}`;
    const token = await launch(learner, { agsEndpoint: undefined });
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    const session = await api.sessionDb.getSession(sessionId) as any;

    const out = await api.finishSession(session, true);
    expect(out.gradePosted).toBe(true);           // stub path still "posts" — there is just no grade line
    const rec = await record(learner);
    expect(rec.gradeState).toBe('none');
    expect(rec.status).toBe('completed');
  });
});

describe('retry', () => {
  it('the next launch retries an owed grade and marks it posted', async () => {
    const learner = `cr-retry-${++counter}`;
    const token = await launch(learner);
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    const session = await api.sessionDb.getSession(sessionId) as any;

    grade.post.mockRejectedValueOnce(Object.assign(new Error('down'), {
      isAxiosError: true, response: { status: 503, data: 'x' },
    }));
    await api.finishSession(session, true);
    expect((await record(learner)).gradeState).toBe('failed');

    grade.post.mockClear();                        // retry should call once more
    await launch(learner);                         // same learner+module → noteLaunch retry
    await waitFor(async () => (await record(learner)).gradeState === 'posted');

    const rec = await record(learner);
    expect(rec.gradePostAttempts).toBe(2);
    expect(rec.gradePostedAt).toBeTruthy();
    // The retry used the stored posting fields, not a live session.
    expect(grade.post).toHaveBeenCalledTimes(1);
    expect(grade.post.mock.calls[0][0].agsEndpoint).toBe('https://canvas.example.test/lineitem/1');
    expect(grade.post.mock.calls[0][1]).toBe(1);
  });

  it('a posted record is not retried on the next launch', async () => {
    const learner = `cr-noretry-${++counter}`;
    const token = await launch(learner);
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    await api.finishSession(await api.sessionDb.getSession(sessionId) as any, true);
    expect((await record(learner)).gradeState).toBe('posted');

    grade.post.mockClear();
    await launch(learner);
    await new Promise(r => setTimeout(r, 100));
    expect(grade.post).not.toHaveBeenCalled();
  });

  it('the admin retry posts every owed grade once and the list hides posting fields', async () => {
    // One owed record (failed above pattern), one already posted.
    const owing = `cr-admin-${++counter}`;
    const token = await launch(owing);
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    grade.post.mockRejectedValueOnce(new Error('canvas down'));
    await api.finishSession(await api.sessionDb.getSession(sessionId) as any, true);

    const pending = await api.listPendingGrades();
    const mine = pending.find((r: any) => r.recordRef === api.recordRef(owing, MODULE)) as any;
    expect(mine).toBeTruthy();
    expect(mine.posting).toBeUndefined();            // server-side only
    expect(mine.learnerKey).toBeUndefined();         // the learner key never leaves the server either
    expect(mine.gradeState).toBe('failed');

    grade.post.mockClear();
    const out = await api.retryAllPendingGrades();
    expect(out.retried).toBeGreaterThanOrEqual(1);
    expect(out.posted).toBeGreaterThanOrEqual(1);
    expect((await record(owing)).gradeState).toBe('posted');
    // Posted is terminal: the raw sub and line item address are gone.
    const posted = await record(owing);
    expect(posted.posting?.ltiSub).toBeUndefined();
    expect(posted.posting?.lineItemUrl).toBeUndefined();
  });
});

describe('scrubbing and status', () => {
  it('a posted record keeps status completed and drops the posting secrets', async () => {
    const learner = `cr-scrub-${++counter}`;
    const token = await launch(learner);
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    await api.finishSession(await api.sessionDb.getSession(sessionId) as any, true);
    const rec = await record(learner);
    expect(rec.gradeState).toBe('posted');
    expect(rec.status).toBe('completed');
    expect(rec.posting?.ltiSub).toBeUndefined();
    expect(rec.posting?.lineItemUrl).toBeUndefined();

    // A relaunch must not flip status back or re-store the secrets.
    await launch(learner);
    const again = await record(learner);
    expect(again.status).toBe('completed');
    expect(again.posting?.ltiSub).toBeUndefined();
    expect(again.posting?.lineItemUrl).toBeUndefined();
  });

  it('a none record scrubs the sub immediately', async () => {
    const learner = `cr-scrubnone-${++counter}`;
    const token = await launch(learner, { agsEndpoint: undefined });
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    await api.finishSession(await api.sessionDb.getSession(sessionId) as any, true);
    const rec = await record(learner);
    expect(rec.gradeState).toBe('none');
    expect(rec.posting?.ltiSub).toBeUndefined();
  });
});

describe('admin grade routes', () => {
  // Seeded local accounts: admin@cap.local holds only 'admin', instructor@cap.local only 'instructor'.
  const adminToken = () => api.issueAdminToken('admin@cap.local');
  const instructorToken = () => api.issueAdminToken('instructor@cap.local');

  it('reject non-admin and anonymous callers on both endpoints', async () => {
    const student = await launch(`cr-admin-${++counter}`);   // a student token (no role)
    for (const [method, path] of [['GET', '/admin/grades/pending'], ['POST', '/admin/grades/retry-pending']] as const) {
      expect((await fetch(`${base}${path}`, { method })).status, `${method} anonymous`).toBe(401);
      // A student token is not an admin token at all (another secret, no admin audience): 401, not 403.
      expect((await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${student}` } })).status,
        `${method} student`).toBe(401);
      expect((await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${await instructorToken()}` } })).status,
        `${method} instructor`).toBe(403);
    }
  });

  it('admin list never returns posting fields or the learner key', async () => {
    const learner = `cr-adminview-${++counter}`;
    const token = await launch(learner);
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    grade.post.mockRejectedValueOnce(new Error('down'));
    await api.finishSession(await api.sessionDb.getSession(sessionId) as any, true);

    const r = await fetch(`${base}/admin/grades/pending`, {
      headers: { Authorization: `Bearer ${await adminToken()}` },
    });
    expect(r.status).toBe(200);
    const body: any = await r.json();
    const mine = body.pending.find((x: any) => x.activityId === MODULE);
    expect(mine).toBeTruthy();
    const raw = JSON.stringify(body);
    expect(raw).not.toContain('sub-1');
    expect(raw).not.toContain('lineitem');
    expect(raw).not.toContain(learner);
    expect(mine.posting).toBeUndefined();
    expect(mine.learnerKey).toBeUndefined();
    expect(mine.recordRef).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe('retakes and the owed grade (pre-launch rows 17, 33, 34)', () => {
  const down = () => Object.assign(new Error('down'), { isAxiosError: true, response: { status: 503, data: 'x' } });
  const sessionOf = async (token: string) =>
    api.sessionDb.getSession(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId) as Promise<any>;

  it('a failing retake keeps an owed pass owed, and the pass is posted when Canvas is back', async () => {
    const learner = `cr-owed-${++counter}`;
    grade.post.mockRejectedValue(down());                       // Canvas is down throughout
    await api.finishSession(await sessionOf(await launch(learner)), true);
    expect((await record(learner)).gradeState).toBe('failed');

    const retake = await launch(learner);                       // its launch retry fails too
    grade.post.mockClear();
    await api.finishSession(await sessionOf(retake), false);    // the retake does not pass
    expect(grade.post).not.toHaveBeenCalled();                  // it posts nothing...

    const rec = await record(learner);
    expect(rec.gradeState).toBe('failed');                      // ...and the pass is still owed
    expect(rec.gradeScore).toBe(1);
    expect(rec.lastResult).toEqual({ score: 0, badgeAwarded: false });
    expect(rec.posting?.ltiSub).toBe('sub-1');                  // a retry still needs these
    expect(rec.posting?.lineItemUrl).toBe('https://canvas.example.test/lineitem/1');

    grade.post.mockReset().mockResolvedValue(undefined);        // Canvas is back
    await launch(learner);
    await waitFor(async () => (await record(learner)).gradeState === 'posted');
    expect(grade.post).toHaveBeenCalledTimes(1);
    expect(grade.post.mock.calls[0][1]).toBe(1);                // the owed pass, not the 0
    expect((await record(learner)).posting).toEqual({});
  });

  it('owes the lastResult score of a record written before gradeScore existed', async () => {
    const learner = `cr-legacy-${++counter}`;
    grade.post.mockRejectedValue(down());
    await api.finishSession(await sessionOf(await launch(learner)), true);
    const { gradeScore: _g, ...legacy } = await record(learner);
    await api.completionDb.put(legacy);                         // as a record from before this change
    expect((await record(learner)).gradeScore).toBeUndefined();

    const retake = await launch(learner);
    await api.finishSession(await sessionOf(retake), false);
    const rec = await record(learner);
    expect(rec.gradeState).toBe('failed');
    expect(rec.gradeScore).toBe(1);
  });

  it('a passing retake starts a new grade cycle: the count, posted time and reason are reset', async () => {
    const learner = `cr-cycle-${++counter}`;
    await api.finishSession(await sessionOf(await launch(learner)), true);
    const first = await record(learner);
    expect(first.gradeState).toBe('posted');
    expect(first.gradePostAttempts).toBe(1);
    expect(first.gradePostedAt).toBeTruthy();

    grade.post.mockRejectedValue(down());
    await api.finishSession(await sessionOf(await launch(learner)), true);
    const rec = await record(learner);
    expect(rec.gradeState).toBe('failed');
    expect(rec.gradePostAttempts).toBe(1);                      // this cycle's first try, not the second overall
    expect(rec.gradePostedAt).toBeNull();                       // no stale success on a failed record
    expect(rec.gradeLastReason).toMatch(/503/);
    expect(rec.gradeScore).toBe(1);
  });

  it('a posted or failed-attempt record keeps none of the posting fields', async () => {
    const posted = `cr-empty-${++counter}`;
    await api.finishSession(await sessionOf(await launch(posted)), true);
    expect((await record(posted)).posting).toEqual({});

    const notPassed = `cr-empty-${++counter}`;
    await api.finishSession(await sessionOf(await launch(notPassed)), false);
    expect((await record(notPassed)).posting).toEqual({});
  });
});
