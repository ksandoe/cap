/**
 * surveyLaunch.test.ts — the consent survey launch (work package 7, S1–S5).
 *
 * Covers: survey activities in the admin app (address rules; a thresholds save keeps the kind);
 * the landing status for a survey and for a completed activity; /survey/start (a new hashed
 * ticket each time, redirect only to the saved host, refusals); /survey/resolve and
 * /survey/complete (shared secret, 503 without one, invalid and expired tickets, first
 * completion wins under concurrency, the same ticket twice, completion after the session is
 * gone, exactly one grade post); no reset or retry for a survey; the done page; the limit on
 * wrong secrets; and that no log line carries a ticket or a learner key.
 *
 * Ephemeral port, local JSON store, a fake platform signing real launch tokens, grade posting in
 * stub mode (counted from its log line). No AWS, no Qualtrics.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import { setPlatformEnv, startKeyServer, launch as signedLaunch, CLAIM, PLATFORM, SUB, type KeyServer } from './helpers/fakePlatform';
import { bindPlacement } from './helpers/bindPlacement';

const SECRET = 's'.repeat(48);
const HOST = 'survey.example.test';
const ADDRESS = `https://${HOST}/jfe/form/SV_test1`;
const SURVEY = 'consent-survey';
process.env.USE_LOCAL_DB          = 'true';
process.env.NODE_ENV              = 'production';
process.env.SESSION_JWT_SECRET    = 'survey-test-secret';
process.env.LEARNER_KEY_SECRET    = 'survey-test-learner-secret';
process.env.CAP_LOCAL_DB_FILE     = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-survey-test-')), 'db.json');
process.env.FRONTEND_URL          = 'https://app.example.test';
process.env.SURVEY_HOST_ALLOWLIST = HOST;
process.env.SURVEY_SERVICE_SECRET = SECRET;
setPlatformEnv();

const AGS = 'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint';
const LINEITEM = 'https://canvas.example.test/api/lti/courses/1/line_items/7';

let server: Server;
let base = '';
let ks: KeyServer;
let staffToken = '';
let m: {
  deriveLearnerKey: (iss: string, sub: string) => string;
  completionDb: typeof import('../db/completionDb')['completionDb'];
  surveyTicketDb: typeof import('../db/surveyTicketDb')['surveyTicketDb'];
  sessionDb: typeof import('../db/sessionDb')['sessionDb'];
  deleteCompletion: typeof import('../services/grade/completionService')['deleteCompletion'];
  resetLimiter: () => void;
};

const staff = (p: string, method = 'GET', body?: unknown) => fetch(base + p, {
  method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

beforeAll(async () => {
  ks = await startKeyServer();
  const { app } = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  seedLocalStore();
  const { adminUserDb } = await import('../db/adminUserDb');
  const { issueAdminToken } = await import('../services/identity/adminToken');
  await adminUserDb.create({ email: 'survey-staff@cap.local', roles: ['author', 'instructor'], active: true, createdAt: new Date().toISOString(), createdBy: 'test' });
  staffToken = await issueAdminToken('survey-staff@cap.local');
  m = {
    deriveLearnerKey: (await import('../services/identity/learnerKey')).deriveLearnerKey,
    completionDb: (await import('../db/completionDb')).completionDb,
    surveyTicketDb: (await import('../db/surveyTicketDb')).surveyTicketDb,
    sessionDb: (await import('../db/sessionDb')).sessionDb,
    deleteCompletion: (await import('../services/grade/completionService')).deleteCompletion,
    resetLimiter: (await import('../services/survey/surveyService')).resetSurveyLimiterForTests,
  };
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  const r = await staff('/admin/surveys', 'POST', {
    moduleId: SURVEY, moduleTitle: 'Beginning of course survey', moduleDescription: 'Tell us about yourself.', surveyAddress: ADDRESS,
  });
  expect(r.status).toBe(200);
  await bindPlacement(SURVEY, 'ctx-1', 'survey-link');
});
afterAll(async () => { server?.close(); await ks?.close(); });

/** Launch the survey assignment as one student; returns their session token. */
async function launchAs(sub = SUB, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await signedLaunch(base, ks, {
    sub, [CLAIM.resourceLink]: { id: 'survey-link' }, [CLAIM.context]: { id: 'ctx-1' },
    [AGS]: { lineitem: LINEITEM, scope: ['https://purl.imsglobal.org/spec/lti-ags/scope/score'] },
    ...extra,
  });
  expect(r.status).toBe(302);
  return new URL(r.headers.get('location') ?? '').searchParams.get('token') ?? '';
}
const asStudent = (token: string, p: string, method = 'GET') =>
  fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });
const status = async (token: string) => (await (await asStudent(token, '/session/status')).json()) as any;

/** Press "Start the survey": returns the ticket from the redirect. */
async function start(token: string): Promise<string> {
  const r = await asStudent(token, '/survey/start', 'POST');
  expect(r.status).toBe(200);
  const url = new URL(((await r.json()) as any).redirect);
  expect(url.origin + url.pathname).toBe(ADDRESS);
  return url.searchParams.get('ct') ?? '';
}
/** Qualtrics' Web Service call. */
const svc = (p: 'resolve' | 'complete', body: unknown, secret: string | null = SECRET) => fetch(`${base}/survey/${p}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(secret === null ? {} : { 'X-CAP-Survey-Secret': secret }) },
  body: JSON.stringify(body),
});
const learnerOf = (sub: string) => m.deriveLearnerKey(PLATFORM, sub);

async function captureLogs(body: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const spies = (['log', 'warn', 'error', 'info'] as const).map(k =>
    vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { lines.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); }));
  try { await body(); } finally { spies.forEach(s => s.mockRestore()); }
  return lines.join('\n');
}
const gradePosts = (logs: string) => (logs.match(/GRADE_POSTED/g) ?? []).length;

describe('survey activities in the admin app (S2)', () => {
  const save = (over: Record<string, unknown>) => staff('/admin/surveys', 'POST', {
    moduleId: 'survey-two', moduleTitle: 'T', moduleDescription: 'D', surveyAddress: ADDRESS, ...over });

  it('accept only an https address on an allowed host', async () => {
    for (const surveyAddress of [`http://${HOST}/x`, 'https://evil.example.test/x', 'not an address', `https://user:pw@${HOST}/x`, `${ADDRESS}?ct=abc`, '']) {
      const r = await save({ surveyAddress });
      expect(r.status, surveyAddress).toBe(400);
      expect(((await r.json()) as any).error.code).toBe('BAD_SURVEY_ADDRESS');
    }
    expect((await save({ moduleId: 'Bad ID!' })).status).toBe(400);
    expect((await save({ moduleTitle: '' })).status).toBe(400);
  });

  it('never turn an existing activity of another kind into a survey', async () => {
    const r = await save({ moduleId: 'sim-sales-process' });
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).error.code).toBe('NOT_A_SURVEY');
  });

  it('are listed with the allowed hosts, and offered as activities', async () => {
    const body = await (await staff('/admin/surveys')).json() as any;
    expect(body.hosts).toEqual([HOST]);
    expect(body.surveys).toContainEqual(expect.objectContaining({ moduleId: SURVEY, surveyAddress: ADDRESS }));
    const { recipeDb } = await import('../db/recipeDb');
    expect((await recipeDb.listActiveModules()).map(x => x.moduleId)).toContain(SURVEY);
  });

  it('keep their kind and address when an instructor saves passing thresholds', async () => {
    expect((await staff('/admin/module-config', 'POST', { moduleId: SURVEY, overallMin: 70, dimensionFloor: 50 })).status).toBe(200);
    const cfg = (await (await staff(`/admin/module-config/${SURVEY}`)).json()) as any;
    expect(JSON.stringify(cfg)).toMatch(/"activityKind":"survey"/);
    expect(JSON.stringify(cfg)).toContain(ADDRESS);
  });
});

describe('starting the survey (S3)', () => {
  it('shows a survey on the landing status, not started, then in progress', async () => {
    const token = await launchAs('starter');
    expect(await status(token)).toMatchObject({ status: 'not_started', kind: 'survey' });
    await start(token);
    expect(await status(token)).toMatchObject({ status: 'in_progress', kind: 'survey' });
  });

  it('issues a new ticket each time and stores only its hash', async () => {
    const token = await launchAs('hasher');
    const a = await start(token), b = await start(token);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const db = fs.readFileSync(process.env.CAP_LOCAL_DB_FILE!, 'utf8');
    expect(db).not.toContain(a);
    expect(db).not.toContain(b);
    const row = await m.surveyTicketDb.get(crypto.createHash('sha256').update(a).digest('hex'));
    expect(row).toMatchObject({ learnerKey: learnerOf('hasher'), activityId: SURVEY });
  });

  it('is refused for an activity that is not a survey', async () => {
    const r = await signedLaunch(base, ks, { sub: 'other', [CLAIM.custom]: { activity_id: 'sim-sales-process' } });
    const token = new URL(r.headers.get('location') ?? '').searchParams.get('token') ?? '';
    const s = await asStudent(token, '/survey/start', 'POST');
    expect(s.status).toBe(409);
    expect(((await s.json()) as any).error.code).toBe('NOT_A_SURVEY');
  });

  it('is refused without a session token, and when the saved host is no longer allowed', async () => {
    expect((await fetch(`${base}/survey/start`, { method: 'POST' })).status).toBe(401);
    const token = await launchAs('host-change');
    process.env.SURVEY_HOST_ALLOWLIST = 'other.example.test';
    try {
      const r = await asStudent(token, '/survey/start', 'POST');
      expect(r.status).toBe(503);
      expect(((await r.json()) as any).error.code).toBe('SURVEY_NOT_CONFIGURED');
    } finally { process.env.SURVEY_HOST_ALLOWLIST = HOST; }
  });
});

describe('Qualtrics calls (S4)', () => {
  it('need the shared secret; without one configured they answer 503', async () => {
    const token = await launchAs('secretive');
    const ct = await start(token);
    expect((await svc('resolve', { ct }, null)).status).toBe(401);
    expect((await svc('resolve', { ct }, 'wrong')).status).toBe(401);
    expect((await svc('complete', { ct }, SECRET.slice(0, -1) + 'x')).status).toBe(401);
    process.env.SURVEY_SERVICE_SECRET = 'too-short';
    try {
      expect((await svc('resolve', { ct }, 'too-short')).status).toBe(503);
    } finally { process.env.SURVEY_SERVICE_SECRET = SECRET; }
    delete process.env.SURVEY_SERVICE_SECRET;
    try {
      expect((await svc('resolve', { ct }, '')).status).toBe(503);
    } finally { process.env.SURVEY_SERVICE_SECRET = SECRET; }
    m.resetLimiter();
  });

  it('resolve gives the ticket\'s learner key, and nothing for an unknown, malformed or expired ticket', async () => {
    const token = await launchAs('resolver');
    const ct = await start(token);
    const r = await svc('resolve', { ct });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'ok', learnerKey: learnerOf('resolver') });
    for (const bad of [{ ct: 'x'.repeat(43) }, { ct: 'short' }, { ct: 42 }, {}]) {
      const b = await svc('resolve', bad);
      expect(b.status).toBe(404);
      expect(await b.json()).toEqual({ status: 'invalid' });
    }
    const row = await m.surveyTicketDb.get(crypto.createHash('sha256').update(ct).digest('hex'));
    row!.ttl = Math.floor(Date.now() / 1000) - 1;   // expired, not yet removed by DynamoDB
    expect((await svc('resolve', { ct })).status).toBe(404);
    expect((await svc('complete', { ct })).status).toBe(404);
  });

  it('the first completion wins, posts 1.0 once, and closes the survey to this student', async () => {
    const token = await launchAs('finisher');
    const first = await start(token), second = await start(token);
    let logs = await captureLogs(async () => {
      const r = await svc('complete', { ct: first, answers: 'never stored' });
      expect(await r.json()).toEqual({ status: 'recorded' });
    });
    expect(gradePosts(logs)).toBe(1);
    expect(logs).toMatch(/GRADE_POSTED.*"score":1/);
    const record = await m.completionDb.get(learnerOf('finisher'), SURVEY) as any;
    expect(record).toMatchObject({ status: 'completed', gradeState: 'posted', lastResult: { score: 1 } });
    expect(JSON.stringify(record)).not.toMatch(/never stored|answers/);

    logs = await captureLogs(async () => {
      expect(await (await svc('complete', { ct: first })).json()).toEqual({ status: 'recorded' });
      expect(await (await svc('complete', { ct: second })).json()).toEqual({ status: 'duplicate' });
    });
    expect(gradePosts(logs)).toBe(0);

    expect(await (await svc('resolve', { ct: second })).json()).toEqual({ status: 'already_completed' });
    const s = await asStudent(token, '/survey/start', 'POST');
    expect(s.status).toBe(409);
    expect(((await s.json()) as any).error.code).toBe('ALREADY_COMPLETED');
    expect(await status(token)).toEqual({ status: 'completed', kind: 'survey', grade: 'posted', canOpen: false, testMode: false });
    // a relaunch from Canvas days later still shows Completed and no button
    expect(await status(await launchAs('finisher'))).toMatchObject({ status: 'completed', canOpen: false });
  });

  it('two tickets completing at once: exactly one recorded, one duplicate, one grade post', async () => {
    const token = await launchAs('racer');
    const a = await start(token), b = await start(token);
    let answers: any[] = [];
    const logs = await captureLogs(async () => {
      answers = await Promise.all([svc('complete', { ct: a }), svc('complete', { ct: b })].map(async p => (await p).json()));
    });
    expect(answers.map(x => x.status).sort()).toEqual(['duplicate', 'recorded']);
    expect(gradePosts(logs)).toBe(1);
  });

  it('the same ticket twice at once: both recorded, one grade post', async () => {
    const token = await launchAs('double');
    const ct = await start(token);
    let answers: any[] = [];
    const logs = await captureLogs(async () => {
      answers = await Promise.all([svc('complete', { ct }), svc('complete', { ct })].map(async p => (await p).json()));
    });
    expect(answers).toEqual([{ status: 'recorded' }, { status: 'recorded' }]);
    expect(gradePosts(logs)).toBe(1);
  });

  it('completes from the completion record after the session is gone', async () => {
    const token = await launchAs('late');
    const ct = await start(token);
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    await m.sessionDb.deleteSession(sessionId);
    const logs = await captureLogs(async () => {
      expect(await (await svc('complete', { ct })).json()).toEqual({ status: 'recorded' });
    });
    expect(gradePosts(logs)).toBe(1);
    expect(await m.completionDb.get(learnerOf('late'), SURVEY)).toMatchObject({ status: 'completed', gradeState: 'posted' });
  });

  it('a launch without a grade line records completion and posts nothing', async () => {
    const token = await launchAs('ungraded', { [AGS]: undefined });
    const ct = await start(token);
    const logs = await captureLogs(async () => {
      expect(await (await svc('complete', { ct })).json()).toEqual({ status: 'recorded' });
    });
    expect(gradePosts(logs)).toBe(0);
    const record = await m.completionDb.get(learnerOf('ungraded'), SURVEY) as any;
    expect(record).toMatchObject({ status: 'completed', gradeState: 'none' });
    expect(record.posting?.ltiSub).toBeUndefined();
  });
});

describe('no second chance (§5a)', () => {
  it('a survey\'s completion record is never deleted, and a survey cannot be retried', async () => {
    await m.deleteCompletion(learnerOf('finisher'), SURVEY);
    expect(await m.completionDb.get(learnerOf('finisher'), SURVEY)).toMatchObject({ status: 'completed' });
    const token = await launchAs('retrier');
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    const r = await asStudent(token, `/session/${sessionId}/retry`, 'POST');
    expect(r.status).toBe(409);
  });
});

describe('the landing status of other activities (S1)', () => {
  it('reads Completed from the completion record, and may be opened again while the session is live', async () => {
    const r = await signedLaunch(base, ks, { sub: 'sim-learner', [CLAIM.custom]: { activity_id: 'sim-sales-process' } });
    const token = new URL(r.headers.get('location') ?? '').searchParams.get('token') ?? '';
    expect(await status(token)).toMatchObject({ status: 'not_started', kind: 'activity' });
    await m.completionDb.update(learnerOf('sim-learner'), 'sim-sales-process', { status: 'completed', gradeState: 'failed' });
    expect(await status(token)).toEqual({ status: 'completed', kind: 'activity', grade: 'pending', canOpen: true, testMode: false });
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;
    await m.sessionDb.deleteSession(sessionId);
    expect(await status(token)).toMatchObject({ status: 'completed', canOpen: false });
  });
});

describe('the done page (S5)', () => {
  it('says done, tries to close the tab, and is not cached', async () => {
    const r = await fetch(`${base}/survey/done`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const html = await r.text();
    expect(html).toMatch(/You're done/);
    expect(html).toMatch(/window\.close\(\)/);
  });
});

describe('guessing the secret', () => {
  it('is slowed: after 20 wrong secrets, more wrong ones get 429, but the right one still works', async () => {
    m.resetLimiter();
    for (let i = 0; i < 20; i++) expect((await svc('resolve', { ct: 'x'.repeat(43) }, 'wrong')).status).toBe(401);
    expect((await svc('resolve', { ct: 'x'.repeat(43) }, 'wrong')).status).toBe(429);
    expect((await svc('complete', { ct: 'x'.repeat(43) }, '')).status).toBe(429);
    // Qualtrics shares addresses with everyone else's surveys: wrong calls must not block ours.
    expect((await svc('resolve', { ct: 'x'.repeat(43) })).status).toBe(404);
    const token = await launchAs('after-the-flood');
    const ct = await start(token);
    expect((await svc('resolve', { ct })).status).toBe(200);
    m.resetLimiter();
    expect((await svc('resolve', { ct: 'x'.repeat(43) }, 'wrong')).status).toBe(401);
    m.resetLimiter();
  });
});

describe('what reaches the logs', () => {
  it('never a ticket or a learner key', async () => {
    let ct = '';
    const logs = await captureLogs(async () => {
      const token = await launchAs('quiet');
      ct = await start(token);
      await svc('resolve', { ct });
      await svc('complete', { ct });
      await svc('resolve', { ct });
    });
    expect(logs).toMatch(/SURVEY_STARTED/);
    expect(logs).toMatch(/SURVEY_COMPLETED/);
    expect(logs).not.toContain(ct);
    expect(logs).not.toContain(learnerOf('quiet'));
  });
});
