/**
 * testMode.test.ts — test courses and production rules (docs/decisions/2026-12-test-mode.md).
 *
 * Guarantees:
 *   1. CAP_MODE is "test" (any case, trimmed) or production; anything else is production.
 *   2. In production only Canvas instructors, TAs, designers and administrators may map an
 *      unmapped assignment. Everyone else sees "not set up yet" and gets no setup ticket. The
 *      lifecycle test activity is not offered, and a production ticket cannot choose it.
 *   3. Only admins can mark a course as a test course, and only a course CAP has seen. In a marked
 *      course anyone may map, the lifecycle test is offered and works, and the landing status says
 *      test mode. Removing the mark restores production rules at the next launch. A failed read of
 *      the mark means production.
 *   4. CAP_MODE=test makes every course a test course.
 *   5. Start over works only on a token from a test course. It removes the learner's sessions
 *      (releasing a SAP account), the completion record (a survey's too) and simulator documents.
 *   6. Logs carry references, never roles, course ids or learner keys.
 *
 * Ephemeral port, local JSON store, a fake platform signing real launch tokens, grade posting in
 * stub mode. No AWS, no Canvas, no Qualtrics.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import { TEST_LIFECYCLE_MODULE_ID } from '@cap/shared';
import { setPlatformEnv, startKeyServer, launch as signedLaunch, CLAIM, ROLE, PLATFORM, DEPLOYMENT, type KeyServer } from './helpers/fakePlatform';
import { bindPlacement } from './helpers/bindPlacement';
import { tokenFromRedirect } from './helpers/launchCode';

const SECRET = 's'.repeat(48);
const HOST = 'survey.example.test';
const ADDRESS = `https://${HOST}/jfe/form/SV_tm`;
const SURVEY = 'tm-survey';
const SIM = 'sim-sales-process';
const AGS = 'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint';
const LINEITEM = 'https://canvas.example.test/api/lti/courses/1/line_items/9';

process.env.USE_LOCAL_DB          = 'true';
process.env.NODE_ENV              = 'production';
process.env.SESSION_JWT_SECRET    = 'test-mode-secret';
process.env.LEARNER_KEY_SECRET    = 'test-mode-learner-secret';
process.env.CAP_LOCAL_DB_FILE     = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-testmode-')), 'db.json');
process.env.FRONTEND_URL          = 'https://app.example.test';
process.env.SURVEY_HOST_ALLOWLIST = HOST;
process.env.SURVEY_SERVICE_SECRET = SECRET;
delete process.env.CAP_MODE;
setPlatformEnv();

let server: Server;
let base = '';
let ks: KeyServer;
let adminToken = '';
let staffToken = '';
let demoModule = '';
let m: {
  bindingDb: typeof import('../db/bindingDb')['bindingDb'];
  bindingKeys: typeof import('../services/lti/activityBinding')['bindingKeys'];
  completionDb: typeof import('../db/completionDb')['completionDb'];
  sessionDb: typeof import('../db/sessionDb')['sessionDb'];
  simStore: typeof import('../db/simDb')['simStore'];
  deriveLearnerKey: (iss: string, sub: string) => string;
  capMode: typeof import('../config/capMode');
  isStaffLaunch: typeof import('../services/lti/testMode')['isStaffLaunch'];
  pool: () => any[];
};

const asAdmin = (token: string, p: string, method = 'GET', body?: unknown) => fetch(base + p, {
  method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const asStudent = (token: string, p: string, method = 'GET') =>
  fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });
const status = async (token: string) => (await (await asStudent(token, '/session/status')).json()) as any;
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

let subs = 0;
/** A launch from one placement. Returns the response. */
const launchAt = (ctx: string, link: string, extra: Record<string, unknown> = {}) => signedLaunch(base, ks, {
  sub: `tm-student-${++subs}`,
  [CLAIM.resourceLink]: { id: link, title: `Assignment ${link}` },
  [CLAIM.context]:      { id: ctx, title: `Course ${ctx}` },
  [CLAIM.roles]:        [ROLE.learner],
  [AGS]: { lineitem: LINEITEM, scope: ['https://purl.imsglobal.org/spec/lti-ags/scope/score'] },
  ...extra,
});
/** Launch a mapped placement; return the session token. */
async function tokenAt(ctx: string, link: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await launchAt(ctx, link, extra);
  expect(r.status).toBe(302);
  return await tokenFromRedirect(base, r);
}
const ticketIn = (html: string) => /name="ticket" value="([^"]+)"/.exec(html)?.[1] ?? '';
const offered = (html: string, id: string) => new RegExp(`value="${id}" required`).test(html);
const setup = (fields: Record<string, string>) => fetch(`${base}/lti/setup`, {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
});
const platformKey = () => m.bindingKeys({ iss: PLATFORM, [CLAIM.deployment]: DEPLOYMENT,
  [CLAIM.resourceLink]: { id: 'x' }, [CLAIM.context]: { id: 'x' } }).platformKey;
const mark = (token: string, contextPart: string, on: boolean) =>
  asAdmin(token, '/admin/test-courses', 'POST', { platformKey: platformKey(), contextPart, on });

async function captureLogs(body: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const spies = (['log', 'warn', 'error', 'info'] as const).map(k =>
    vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { lines.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); }));
  try { await body(); } finally { spies.forEach(s => s.mockRestore()); }
  return lines.join('\n');
}

beforeAll(async () => {
  ks = await startKeyServer();
  const { app } = await import('../app');
  const local = await import('../db/localStore');
  local.seedLocalStore();
  demoModule = local.LOCAL_DEMO_MODULE_ID;
  const { adminUserDb } = await import('../db/adminUserDb');
  const { issueAdminToken } = await import('../services/identity/adminToken');
  const at = new Date().toISOString();
  await adminUserDb.create({ email: 'tm-admin@cap.local', roles: ['admin'], active: true, createdAt: at, createdBy: 'test' });
  await adminUserDb.create({ email: 'tm-staff@cap.local', roles: ['author', 'instructor'], active: true, createdAt: at, createdBy: 'test' });
  adminToken = await issueAdminToken('tm-admin@cap.local');
  staffToken = await issueAdminToken('tm-staff@cap.local');
  m = {
    bindingDb: (await import('../db/bindingDb')).bindingDb,
    bindingKeys: (await import('../services/lti/activityBinding')).bindingKeys,
    completionDb: (await import('../db/completionDb')).completionDb,
    sessionDb: (await import('../db/sessionDb')).sessionDb,
    simStore: (await import('../db/simDb')).simStore,
    deriveLearnerKey: (await import('../services/identity/learnerKey')).deriveLearnerKey,
    capMode: await import('../config/capMode'),
    isStaffLaunch: (await import('../services/lti/testMode')).isStaffLaunch,
    pool: () => JSON.parse(fs.readFileSync(process.env.CAP_LOCAL_DB_FILE!, 'utf8'))['cap-sap-pool'] ?? [],
  };
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  const r = await asAdmin(staffToken, '/admin/surveys', 'POST', {
    moduleId: SURVEY, moduleTitle: 'Test-mode survey', moduleDescription: 'D', surveyAddress: ADDRESS,
  });
  expect(r.status).toBe(200);
});
afterAll(async () => { server?.close(); await ks?.close(); });

describe('CAP_MODE', () => {
  it('is test only for "test", in any case and with spaces; anything else is production', () => {
    const mode = (v?: string) => m.capMode.serverMode(v === undefined ? {} : { CAP_MODE: v });
    for (const v of ['test', 'TEST', ' Test ']) expect(mode(v), v).toBe('test');
    for (const v of [undefined, '', 'production', 'on', 'true', 'tests', 'dev']) expect(mode(v), String(v)).toBe('production');
    const odd = (v?: string) => m.capMode.capModeUnrecognised(v === undefined ? {} : { CAP_MODE: v });
    expect([odd('on'), odd('dev'), odd('production'), odd('test'), odd(undefined), odd('')]).toEqual([true, true, false, false, false, false]);
  });
});

describe('who may map an unmapped assignment, in production', () => {
  it('recognises staff roles only as full role URIs', () => {
    const staff = (roles: unknown) => m.isStaffLaunch({ [CLAIM.roles]: roles });
    for (const r of [ROLE.instructor, ROLE.ta, ROLE.designer, ROLE.instAdmin]) expect(staff([ROLE.user, r]), r).toBe(true);
    for (const r of [[ROLE.learner], [ROLE.user], [], ['Instructor'], 'http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor', undefined])
      expect(staff(r), JSON.stringify(r)).toBe(false);
  });

  it('shows students "not set up yet", with no ticket and no choices', async () => {
    for (const roles of [[ROLE.learner], [ROLE.user], undefined, ['Instructor']]) {
      const logs = await captureLogs(async () => {
        const r = await launchAt('prod-course', 'unmapped-s', { [CLAIM.roles]: roles });
        expect(r.status).toBe(200);
        const html = await r.text();
        expect(html).toMatch(/isn't set up yet/);
        expect(ticketIn(html)).toBe('');
        expect(html).not.toMatch(/<form/);
      });
      expect(logs).toMatch(/LTI_LINK_SETUP_REFUSED/);
      expect(logs).not.toMatch(/vocab\/lis|prod-course/);
    }
  });

  it('shows staff the picker, without the lifecycle test activity', async () => {
    for (const role of [ROLE.instructor, ROLE.ta, ROLE.designer, ROLE.instAdmin]) {
      const r = await launchAt('prod-course', `unmapped-${role.length}-${role.slice(-6)}`, { [CLAIM.roles]: [role] });
      const html = await r.text();
      expect(html, role).toMatch(/Set up this assignment/);
      expect(offered(html, SIM), role).toBe(true);
      expect(offered(html, TEST_LIFECYCLE_MODULE_ID), role).toBe(false);
    }
  });

  it('will not let a production ticket choose the lifecycle test activity', async () => {
    const html = await (await launchAt('prod-course', 'unmapped-t', { [CLAIM.roles]: [ROLE.instructor] })).text();
    const r = await setup({ ticket: ticketIn(html), activityId: TEST_LIFECYCLE_MODULE_ID });
    expect(r.status).toBe(400);
    expect(await r.text()).toMatch(/Choose one of the activities listed/);
  });

  it('lets students open an assignment that is already mapped, with no test mode in the token', async () => {
    await bindPlacement(SIM, 'prod-course', 'mapped-sim');
    const token = await tokenAt('prod-course', 'mapped-sim');
    expect(claimsOf(token).testMode).toBeUndefined();
    expect((await status(token)).testMode).toBe(false);
  });

  it('refuses the lifecycle test activity even when an assignment is mapped to it', async () => {
    await bindPlacement(TEST_LIFECYCLE_MODULE_ID, 'prod-course', 'mapped-test');
    const r = await launchAt('prod-course', 'mapped-test');
    expect(r.status).toBe(500);
  });
});

describe('test courses marked by an admin', () => {
  const CTX = 'course-zq7';

  it('can be marked by admins only, and only for a course CAP has seen', async () => {
    await bindPlacement(SIM, CTX, 'zq7-sim');   // CAP has now seen the course
    expect((await mark(staffToken, CTX, true)).status).toBe(403);
    for (const body of [{}, { platformKey: platformKey(), contextPart: CTX }, { platformKey: platformKey(), contextPart: 'a|b', on: true },
                        { platformKey: platformKey(), contextPart: '#test|x', on: true }, { platformKey: 'nope', contextPart: CTX, on: true }]) {
      expect((await asAdmin(adminToken, '/admin/test-courses', 'POST', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await mark(adminToken, 'never-seen', true)).status).toBe(404);
    const logs = await captureLogs(async () => { expect((await mark(adminToken, CTX, true)).status).toBe(200); });
    expect(logs).toMatch(/TEST_COURSE_CHANGED/);
    expect(logs).toMatch(/"courseRef":"[0-9a-f]{12}"/);
    expect(logs).not.toContain(CTX);
  });

  it('are listed for staff, with the server mode, and never as assignments', async () => {
    const body = await (await asAdmin(staffToken, '/admin/bindings')).json() as any;
    expect(body.serverMode).toBe('production');
    expect(body.testCourses).toContainEqual(expect.objectContaining({ platformKey: platformKey(), contextPart: CTX, setBy: 'tm-admin@cap.local' }));
    expect(body.bindings.some((b: any) => String(b.linkKey).startsWith('#'))).toBe(false);
  });

  it('let anyone map, offer the lifecycle test, and launch it in test mode', async () => {
    const html = await (await launchAt(CTX, 'zq7-new')).text();       // a student
    expect(html).toMatch(/Set up this assignment/);
    expect(offered(html, TEST_LIFECYCLE_MODULE_ID)).toBe(true);
    expect((await setup({ ticket: ticketIn(html), activityId: TEST_LIFECYCLE_MODULE_ID })).status).toBe(200);
    const token = await tokenAt(CTX, 'zq7-new');
    expect(claimsOf(token).testMode).toBe(true);
    expect((await status(token)).testMode).toBe(true);
    expect((await asStudent(token, '/test-activity/in-progress', 'POST')).status).toBe(200);
  });

  it('keep test mode on a relaunch that resumes the session, and lose it once unmarked', async () => {
    await bindPlacement(SURVEY, CTX, 'zq7-resume');
    const first = await tokenAt(CTX, 'zq7-resume', { sub: 'zq7-resumer' });
    const again = await tokenAt(CTX, 'zq7-resume', { sub: 'zq7-resumer' });
    expect(claimsOf(again).sessionId).toBe(claimsOf(first).sessionId);   // resumed, not new
    expect(claimsOf(again).testMode).toBe(true);
    expect((await mark(adminToken, CTX, false)).status).toBe(200);
    try {
      const later = await tokenAt(CTX, 'zq7-resume', { sub: 'zq7-resumer' });
      expect(claimsOf(later).sessionId).toBe(claimsOf(first).sessionId);
      expect(claimsOf(later).testMode).toBeUndefined();
    } finally { expect((await mark(adminToken, CTX, true)).status).toBe(200); }
  });

  it('follow production rules again from the next launch once the mark is removed', async () => {
    expect((await mark(adminToken, CTX, false)).status).toBe(200);
    const body = await (await asAdmin(staffToken, '/admin/bindings')).json() as any;
    expect(body.testCourses.some((t: any) => t.contextPart === CTX)).toBe(false);
    expect(await (await launchAt(CTX, 'zq7-other')).text()).toMatch(/isn't set up yet/);
    expect((await launchAt(CTX, 'zq7-new')).status).toBe(500);           // the lifecycle test is refused
    const token = await tokenAt(CTX, 'zq7-sim');
    expect(claimsOf(token).testMode).toBeUndefined();
    expect((await asStudent(token, '/test-activity/in-progress', 'POST')).status).toBe(403);
    expect((await asStudent(token, '/session/start-over', 'POST')).status).toBe(403);
  });

  it('count as production when the mark cannot be read', async () => {
    await bindPlacement(SIM, 'course-flaky', 'flaky-sim');
    expect((await mark(adminToken, 'course-flaky', true)).status).toBe(200);
    const spy = vi.spyOn(m.bindingDb, 'getTestCourse').mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'ProvisionedThroughputExceededException' }));
    try {
      const logs = await captureLogs(async () => {
        expect(await (await launchAt('course-flaky', 'flaky-new')).text()).toMatch(/isn't set up yet/);
      });
      expect(logs).toMatch(/TEST_COURSE_READ_FAILED/);
    } finally { spy.mockRestore(); }
    expect(await (await launchAt('course-flaky', 'flaky-new')).text()).toMatch(/Set up this assignment/);
  });
});

describe('CAP_MODE=test', () => {
  it('makes every course a test course', async () => {
    process.env.CAP_MODE = 'test';
    try {
      const html = await (await launchAt('any-course', 'any-new')).text();   // a student, an unmarked course
      expect(html).toMatch(/Set up this assignment/);
      expect(offered(html, TEST_LIFECYCLE_MODULE_ID)).toBe(true);
      const body = await (await asAdmin(staffToken, '/admin/bindings')).json() as any;
      expect(body.serverMode).toBe('test');
    } finally { delete process.env.CAP_MODE; }
  });
});

describe('start over', () => {
  const CTX = 'course-so';
  beforeAll(async () => {
    await bindPlacement(SURVEY, CTX, 'so-survey');
    await bindPlacement(SIM, CTX, 'so-sim');
    await bindPlacement(demoModule, CTX, 'so-live');
    expect((await mark(adminToken, CTX, true)).status).toBe(200);
  });

  const svc = (p: 'resolve' | 'complete', ct: string) => fetch(`${base}/survey/${p}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CAP-Survey-Secret': SECRET },
    body: JSON.stringify({ ct }),
  });
  async function finishSurvey(token: string) {
    const r = await asStudent(token, '/survey/start', 'POST');
    expect(r.status).toBe(200);
    const ct = new URL(((await r.json()) as any).redirect).searchParams.get('ct') ?? '';
    expect(((await (await svc('complete', ct)).json()) as any).status).toBe('recorded');
  }

  it('is refused on a token from a production course, and removes nothing', async () => {
    await bindPlacement(SURVEY, 'prod-course', 'prod-survey');
    const sub = 'so-prod-student';
    const token = await tokenAt('prod-course', 'prod-survey', { sub });
    await finishSurvey(token);
    const r = await asStudent(token, '/session/start-over', 'POST');
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).error.code).toBe('NOT_TEST_COURSE');
    expect((await m.completionDb.get(m.deriveLearnerKey(PLATFORM, sub), SURVEY))?.status).toBe('completed');
  });

  it('lets a tester take a survey again, with a new grade post', async () => {
    const sub = 'so-survey-tester';
    let posts = 0;
    const logs = await captureLogs(async () => {
      const token = await tokenAt(CTX, 'so-survey', { sub });
      await finishSurvey(token);
      expect((await status(token)).status).toBe('completed');
      expect((await asStudent(token, '/session/start-over', 'POST')).status).toBe(200);
      expect(await m.completionDb.get(m.deriveLearnerKey(PLATFORM, sub), SURVEY)).toBeNull();
      const again = await tokenAt(CTX, 'so-survey', { sub });
      expect((await status(again)).status).toBe('not_started');
      await finishSurvey(again);
      expect((await status(again)).status).toBe('completed');
    });
    posts = (logs.match(/GRADE_POSTED/g) ?? []).length;
    expect(posts).toBe(2);
    expect(logs).toMatch(/TEST_START_OVER/);
    expect(logs).not.toContain(m.deriveLearnerKey(PLATFORM, sub));
  });

  it('removes the simulator documents and every session for the activity', async () => {
    const sub = 'so-sim-tester';
    const token = await tokenAt(CTX, 'so-sim', { sub });
    const scope = { learnerKey: m.deriveLearnerKey(PLATFORM, sub), activityId: SIM };
    expect(await m.simStore.getInstance(scope)).not.toBeNull();
    expect((await asStudent(token, '/session/start-over', 'POST')).status).toBe(200);
    expect(await m.simStore.getInstance(scope)).toBeNull();
    expect(await m.sessionDb.getSession(claimsOf(token).sessionId)).toBeFalsy();
    expect(await m.sessionDb.findActiveSession(scope.learnerKey, SIM)).toBeFalsy();
  });

  it('gives back a live activity\'s SAP account', async () => {
    const token = await tokenAt(CTX, 'so-live', { sub: 'so-live-tester' });
    const session: any = await m.sessionDb.getSession(claimsOf(token).sessionId);
    expect(session?.sapUsername).toBeTruthy();
    const account = () => m.pool().find((a: any) => a.sapUsername === session.sapUsername);
    expect(account()?.status).not.toBe('available');
    expect((await asStudent(token, '/session/start-over', 'POST')).status).toBe(200);
    expect(account()?.status).toBe('available');
  });
});
