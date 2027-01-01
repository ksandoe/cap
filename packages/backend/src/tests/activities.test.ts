/**
 * activities.test.ts — Instructor → Activities (WP8 part B,
 * docs/decisions/2026-12-instructor-activities.md §4).
 *
 * Guarantees:
 *   1. An instructor creates an activity from a published, complete module (simulator or live)
 *      or from a Qualtrics survey on an allowed host. Bad input is refused with a reason.
 *   2. Only ready activities are offered on the Canvas setup page and the Assignments page.
 *      Retired activities, and activities whose module lost its check-in questions, are not;
 *      an assignment already mapped to a retired activity keeps launching.
 *   3. Once an assignment uses an activity, its module and simulator/live setting are locked.
 *   4. "Make it an activity" keeps a legacy module's ID, so its mapped assignments keep working.
 *   5. An activity whose ID differs from its module's runs on the module's recipe: the session
 *      pins recipeModuleId, the student sees the activity's title, check-in questions come from
 *      the module, and completion, resume and research records are keyed by the activity.
 *      Two activities built on one module keep separate completions.
 *
 * Ephemeral port, local JSON store, a fake platform signing real launch tokens, grade posting in
 * stub mode. No AWS, no Canvas, no Qualtrics.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import { setPlatformEnv, startKeyServer, launch as signedLaunch, CLAIM, PLATFORM, type KeyServer } from './helpers/fakePlatform';
import { bindPlacement } from './helpers/bindPlacement';
import { tokenFromRedirect } from './helpers/launchCode';

const HOST = 'survey.example.test';
const ADDRESS = `https://${HOST}/jfe/form/SV_act1`;
const SIM = 'sim-sales-process';
const AGS = 'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint';
const LINEITEM = 'https://canvas.example.test/api/lti/courses/1/line_items/11';

process.env.USE_LOCAL_DB          = 'true';
process.env.NODE_ENV              = 'production';
process.env.SESSION_JWT_SECRET    = 'activities-test-secret';
process.env.LEARNER_KEY_SECRET    = 'activities-test-learner-secret';
process.env.CAP_LOCAL_DB_FILE     = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-activities-')), 'db.json');
process.env.FRONTEND_URL          = 'https://app.example.test';
process.env.SURVEY_HOST_ALLOWLIST = HOST;
delete process.env.CAP_MODE;
setPlatformEnv();

let server: Server;
let base = '';
let ks: KeyServer;
let instructorToken = '';
let authorToken = '';
let demoModule = '';
let m: {
  recipeDb: typeof import('../db/recipeDb')['recipeDb'];
  sessionDb: typeof import('../db/sessionDb')['sessionDb'];
  completionDb: typeof import('../db/completionDb')['completionDb'];
  moduleConfigDb: typeof import('../db/moduleConfigDb')['moduleConfigDb'];
  deriveLearnerKey: (iss: string, sub: string) => string;
  setupPage: typeof import('../services/lti/setupPage');
  bindingService: typeof import('../services/admin/bindingService');
  normalizeAttempt: typeof import('../services/research/evalExport')['normalizeAttempt'];
};

const api = (token: string, p: string, method = 'GET', body?: unknown) => fetch(base + p, {
  method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const asInstructor = async (p: string, method = 'GET', body?: unknown) => {
  const r = await api(instructorToken, p, method, body);
  return { status: r.status, body: (await r.json()) as any };
};
const db = () => JSON.parse(fs.readFileSync(process.env.CAP_LOCAL_DB_FILE!, 'utf8'));

/** Calls a handler with a fake req/res; returns status and JSON body. */
async function run(handler: (req: any, res: any) => Promise<void>, req: Record<string, unknown>) {
  let status = 200; let body: any;
  const res = { status(s: number) { status = s; return res; }, json(b: unknown) { body = b; return res; } };
  await handler({ params: {}, query: {}, body: {}, ...req }, res);
  return { status, body };
}

const picker = () => m.setupPage.renderPicker('ticket', {
  platformKey: 'iss|dep', linkKey: 'ctx-setup|link-setup', titles: {}, testMode: false,
} as any);
const offeredOnAssignments = async () =>
  (await run(m.bindingService.listBindingsHandler, {})).body.activities.map((a: any) => a.moduleId) as string[];

/** Launch a mapped placement as one student; returns their session token. */
async function launchAs(sub: string, ctx: string, link: string): Promise<string> {
  const r = await signedLaunch(base, ks, {
    sub, [CLAIM.resourceLink]: { id: link }, [CLAIM.context]: { id: ctx },
    [AGS]: { lineitem: LINEITEM, scope: ['https://purl.imsglobal.org/spec/lti-ags/scope/score'] },
  });
  expect(r.status).toBe(302);
  const token = await tokenFromRedirect(base, r);
  expect(token).not.toBe('');
  return token;
}
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

const moduleActivity = (title: string, extra: Record<string, unknown> = {}) => asInstructor('/admin/activities', 'POST', {
  source: 'module', recipeModuleId: SIM, activityKind: 'sim', title, description: `${title} — description.`, ...extra,
});

beforeAll(async () => {
  ks = await startKeyServer();
  const { app } = await import('../app');
  const local = await import('../db/localStore');
  local.seedLocalStore();
  demoModule = local.LOCAL_DEMO_MODULE_ID;
  const { adminUserDb } = await import('../db/adminUserDb');
  const { issueAdminToken } = await import('../services/identity/adminToken');
  const at = new Date().toISOString();
  await adminUserDb.create({ email: 'act-instructor@cap.local', roles: ['instructor'], active: true, createdAt: at, createdBy: 'test' });
  await adminUserDb.create({ email: 'act-author@cap.local', roles: ['author'], active: true, createdAt: at, createdBy: 'test' });
  instructorToken = await issueAdminToken('act-instructor@cap.local');
  authorToken = await issueAdminToken('act-author@cap.local');
  m = {
    recipeDb: (await import('../db/recipeDb')).recipeDb,
    sessionDb: (await import('../db/sessionDb')).sessionDb,
    completionDb: (await import('../db/completionDb')).completionDb,
    moduleConfigDb: (await import('../db/moduleConfigDb')).moduleConfigDb,
    deriveLearnerKey: (await import('../services/identity/learnerKey')).deriveLearnerKey,
    setupPage: await import('../services/lti/setupPage'),
    bindingService: await import('../services/admin/bindingService'),
    normalizeAttempt: (await import('../services/research/evalExport')).normalizeAttempt,
  };
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => { server?.close(); await ks?.close(); });

describe('creating activities', () => {
  it('is for the instructor role only', async () => {
    const r = await api(authorToken, '/admin/activities');
    expect(r.status).toBe(403);
  });

  it('lists the seeded activities, the modules to build from, the survey hosts and the defaults', async () => {
    const { status, body } = await asInstructor('/admin/activities');
    expect(status).toBe(200);
    const ids = body.activities.map((a: any) => a.activityId);
    expect(ids).toEqual(expect.arrayContaining([SIM, demoModule]));
    expect(body.activities.every((a: any) => a.status === 'ready')).toBe(true);
    const sim = body.modules.find((x: any) => x.moduleId === SIM);
    expect(sim).toMatchObject({ complete: true, simAvailable: true });
    expect(body.hosts).toContain(HOST);
    expect(body.defaults).toMatchObject({ overallMin: expect.any(Number), dimensionFloor: expect.any(Number) });
  });

  it('creates a module activity with a new ID, copying the simulator assignment', async () => {
    const r = await moduleActivity('Sales Process, Section 2', { overallMin: 70, dimensionFloor: 50 });
    expect(r.status).toBe(200);
    expect(r.body.activityId).toMatch(/^sales-process-section-2-[a-z0-9]{4}$/);
    const cfg = await m.moduleConfigDb.getConfig(r.body.activityId);
    expect(cfg).toMatchObject({
      source: 'module', recipeModuleId: SIM, activityKind: 'sim', simAssignmentId: 'pilot-sales-process',
      title: 'Sales Process, Section 2', overallMin: 70, dimensionFloor: 50, createdBy: 'act-instructor@cap.local',
    });
  });

  it('creates a survey activity; the list shows its host only, the edit form the full address', async () => {
    const r = await asInstructor('/admin/activities', 'POST', {
      source: 'survey', title: 'End of course survey', description: 'Tell us how it went.', surveyAddress: ADDRESS,
    });
    expect(r.status).toBe(200);
    const list = await asInstructor('/admin/activities');
    const row = list.body.activities.find((a: any) => a.activityId === r.body.activityId);
    expect(row).toMatchObject({ source: 'survey', activityKind: 'survey', surveyHost: HOST, status: 'ready' });
    expect(JSON.stringify(row)).not.toContain('SV_act1');
    const detail = await asInstructor(`/admin/activities/${r.body.activityId}`);
    expect(detail.body.activity.surveyAddress).toBe(ADDRESS);
  });

  it.each([
    [{ source: 'other' }, 'BAD_SOURCE'],
    [{ title: '' }, 'BAD_TITLE'],
    [{ title: 'x'.repeat(201) }, 'BAD_TITLE'],
    [{ description: 'x'.repeat(2001) }, 'BAD_DESCRIPTION'],
    [{ overallMin: 101 }, 'BAD_THRESHOLD'],
    [{ dimensionFloor: 2.5 }, 'BAD_THRESHOLD'],
    [{ recipeModuleId: 'no-such-module' }, 'BAD_MODULE'],
    [{ activityKind: 'survey' }, 'BAD_KIND'],
  ])('refuses %j with %s', async (change, code) => {
    const r = await moduleActivity('Refused', change);
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe(code);
  });

  it('accepts an activity with no description (a note for staff, optional)', async () => {
    const r = await moduleActivity('No notes', { description: '' });
    expect(r.status).toBe(200);
  });

  it('refuses the simulator for a module with no simulator assignment', async () => {
    const r = await moduleActivity('Demo on sim', { recipeModuleId: demoModule, activityKind: 'sim' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('NO_SIMULATOR');
    expect((await moduleActivity('Demo live', { recipeModuleId: demoModule, activityKind: 'live' })).status).toBe(200);
  });

  it('refuses a module with no check-in questions', async () => {
    const recipe = (await m.recipeDb.getActiveRecipe(SIM))!;
    await m.recipeDb.saveRecipe({ ...recipe, recipeId: 'bare-copy', moduleId: 'bare-activity-module', checkinQuestions: undefined } as any);
    const r = await moduleActivity('Bare', { recipeModuleId: 'bare-activity-module', activityKind: 'live' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('MODULE_INCOMPLETE');
  });

  it('refuses a survey address off the allowlist, or not https', async () => {
    for (const surveyAddress of ['https://evil.example.test/jfe/form/SV_x', `http://${HOST}/jfe/form/SV_x`, '']) {
      const r = await asInstructor('/admin/activities', 'POST',
        { source: 'survey', title: 'S', description: 'D', surveyAddress });
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe('BAD_SURVEY_ADDRESS');
    }
  });
});

describe('which activities are offered', () => {
  it('offers a new ready activity on the setup page and the Assignments page', async () => {
    const { body } = await moduleActivity('Offered activity');
    expect(await picker()).toContain(`value="${body.activityId}"`);
    expect(await picker()).toContain('Offered activity');
    expect(await offeredOnAssignments()).toContain(body.activityId);
  });

  it('does not offer a retired activity, and offers it again once restored', async () => {
    const { body } = await moduleActivity('Retire me');
    expect((await asInstructor(`/admin/activities/${body.activityId}/retire`, 'POST', { retired: true })).status).toBe(200);
    expect(await picker()).not.toContain(`value="${body.activityId}"`);
    expect(await offeredOnAssignments()).not.toContain(body.activityId);
    const bind = await run(m.bindingService.bindHandler,
      { body: { platformKey: 'iss|dep', linkKey: 'ctx|retired', activityId: body.activityId }, session: { email: 'i@cap.local' } });
    expect(bind.status).toBe(400);
    expect(bind.body.error.code).toBe('ACTIVITY_NOT_READY');
    const row = (await asInstructor('/admin/activities')).body.activities.find((a: any) => a.activityId === body.activityId);
    expect(row).toMatchObject({ retired: true, status: 'retired' });

    await asInstructor(`/admin/activities/${body.activityId}/retire`, 'POST', { retired: false });
    expect(await offeredOnAssignments()).toContain(body.activityId);
  });

  it('does not offer an activity whose module lost its check-in questions', async () => {
    const recipe = (await m.recipeDb.getActiveRecipe(SIM))!;
    const { body } = await moduleActivity('Module goes bare');
    await m.recipeDb.saveRecipe({ ...recipe, checkinQuestions: undefined } as any);
    try {
      expect(await offeredOnAssignments()).not.toContain(body.activityId);
      const row = (await asInstructor('/admin/activities')).body.activities.find((a: any) => a.activityId === body.activityId);
      expect(row.status).toBe('module_incomplete');
    } finally {
      await m.recipeDb.saveRecipe(recipe);
    }
    expect(await offeredOnAssignments()).toContain(body.activityId);
  });

  it('does not offer a legacy module that is not an activity, nor an unknown ID', async () => {
    const bind = await run(m.bindingService.bindHandler,
      { body: { platformKey: 'iss|dep', linkKey: 'ctx|unknown', activityId: 'no-such-activity' }, session: { email: 'i@cap.local' } });
    expect(bind.status).toBe(400);
    expect(bind.body.error.code).toBe('UNKNOWN_ACTIVITY');
  });

  it('keeps launching an assignment mapped to an activity that is later retired', async () => {
    const { body } = await moduleActivity('Mapped then retired');
    await bindPlacement(body.activityId, 'ctx-r', 'link-r');
    await asInstructor(`/admin/activities/${body.activityId}/retire`, 'POST', { retired: true });
    const token = await launchAs('retired-student', 'ctx-r', 'link-r');
    expect(claimsOf(token).moduleId).toBe(body.activityId);
  });
});

describe('editing an activity', () => {
  it('changes title, description and thresholds, and logs what changed', async () => {
    const { body } = await moduleActivity('Edit me');
    const r = await asInstructor(`/admin/activities/${body.activityId}`, 'PUT',
      { title: 'Edited', description: 'New words.', overallMin: 80 });
    expect(r.status).toBe(200);
    expect(r.body.changed).toEqual(['title', 'description', 'overallMin']);
    const cfg = await m.moduleConfigDb.getConfig(body.activityId);
    expect(cfg).toMatchObject({ title: 'Edited', description: 'New words.', overallMin: 80 });
  });

  it('may switch module or simulator/live while unused, and locks them once an assignment uses it', async () => {
    const { body } = await moduleActivity('Lock me');
    const free = await asInstructor(`/admin/activities/${body.activityId}`, 'PUT', { activityKind: 'live' });
    expect(free.status).toBe(200);
    expect((await m.moduleConfigDb.getConfig(body.activityId)).simAssignmentId).toBeUndefined();

    await bindPlacement(body.activityId, 'ctx-l', 'link-l');
    const locked = await asInstructor(`/admin/activities/${body.activityId}`, 'PUT', { activityKind: 'sim' });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('ACTIVITY_IN_USE');
    const row = (await asInstructor('/admin/activities')).body.activities.find((a: any) => a.activityId === body.activityId);
    expect(row).toMatchObject({ locked: true, assignments: 1, activityKind: 'live' });
    // Title and thresholds stay editable.
    expect((await asInstructor(`/admin/activities/${body.activityId}`, 'PUT', { title: 'Still editable' })).status).toBe(200);
  });

  it('refuses a survey address on a module activity', async () => {
    const { body } = await moduleActivity('Not a survey');
    const r = await asInstructor(`/admin/activities/${body.activityId}`, 'PUT', { surveyAddress: ADDRESS });
    expect(r.body.error.code).toBe('NOT_A_SURVEY');
  });
});

describe('making a legacy module an activity', () => {
  const LEGACY = 'legacy-module';

  it('lists a published module with no activity row as legacy, and adopts it under its own ID', async () => {
    const recipe = (await m.recipeDb.getActiveRecipe(SIM))!;
    await m.recipeDb.saveRecipe({ ...recipe, recipeId: 'legacy-copy', moduleId: LEGACY, moduleTitle: 'Legacy module' } as any);
    // A legacy module may have a config row (thresholds, kind) from before activities: still not an activity.
    await m.moduleConfigDb.saveConfig({ moduleId: LEGACY, overallMin: 65, dimensionFloor: 45, activityKind: 'live' } as any);
    await bindPlacement(LEGACY, 'ctx-legacy', 'link-legacy');

    let list = await asInstructor('/admin/activities');
    expect(list.body.legacy.map((l: any) => l.moduleId)).toContain(LEGACY);
    expect(list.body.activities.map((a: any) => a.activityId)).not.toContain(LEGACY);
    expect(await offeredOnAssignments()).not.toContain(LEGACY);

    const r = await asInstructor(`/admin/activities/${LEGACY}/adopt`, 'POST', {});
    expect(r.status).toBe(200);
    expect(r.body.activityId).toBe(LEGACY);
    list = await asInstructor('/admin/activities');
    expect(list.body.legacy.map((l: any) => l.moduleId)).not.toContain(LEGACY);
    const row = list.body.activities.find((a: any) => a.activityId === LEGACY);
    expect(row).toMatchObject({ title: 'Legacy module', source: 'module', assignments: 1, activityKind: 'live', overallMin: 65 });
    expect((await m.moduleConfigDb.getConfig(LEGACY)).recipeModuleId).toBeUndefined();

    const again = await asInstructor(`/admin/activities/${LEGACY}/adopt`, 'POST', {});
    expect(again.body.error.code).toBe('ALREADY_ACTIVITY');
  });

  it('does not let an adopted module activity change module', async () => {
    const r = await asInstructor(`/admin/activities/${LEGACY}`, 'PUT', { recipeModuleId: demoModule });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('NOT_CHANGEABLE');
  });

  it('refuses the lifecycle test and unknown modules', async () => {
    expect((await asInstructor('/admin/activities/lifecycle-test/adopt', 'POST', {})).body.error.code).toBe('BAD_MODULE');
    expect((await asInstructor('/admin/activities/no-such-module/adopt', 'POST', {})).status).toBe(404);
  });
});

describe('running an activity whose ID differs from its module', () => {
  let activityA = '';
  let activityB = '';
  const SUB = 'activity-student';

  beforeAll(async () => {
    activityA = (await moduleActivity('Section A sales', { overallMin: 0, dimensionFloor: 0 })).body.activityId;
    activityB = (await moduleActivity('Section B sales', { overallMin: 0, dimensionFloor: 0 })).body.activityId;
    await bindPlacement(activityA, 'ctx-run', 'link-a');
    await bindPlacement(activityB, 'ctx-run', 'link-b');
  });

  it('pins the module on the session, shows the activity title, and serves the module\'s check-in', async () => {
    const token = await launchAs(SUB, 'ctx-run', 'link-a');
    const claims = claimsOf(token);
    expect(claims.moduleId).toBe(activityA);
    const session = await m.sessionDb.getSession(claims.sessionId) as any;
    expect(session).toMatchObject({ moduleId: activityA, recipeModuleId: SIM });
    const module = (await m.recipeDb.getActiveRecipe(SIM))!;
    expect(session.recipeVersion).toBe(module.version);

    const recipe = await (await api(token, `/recipe/${activityA}`)).json() as any;
    expect(recipe).toMatchObject({ moduleId: activityA, moduleTitle: 'Section A sales', moduleDescription: 'Section A sales — description.' });
    expect(recipe.learningOutcomes).toEqual(module.learningOutcomes);

    const checkin = await api(token, '/assessment/checkin-questions', 'POST', {});
    expect(checkin.status).toBe(200);
    const qs = ((await checkin.json()) as any).questions;
    expect(qs.map((q: any) => q.questionKey)).toEqual(module.checkinQuestions!.map(q => q.questionKey));
  });

  it('resumes the same session on a relaunch of the same activity', async () => {
    const first = claimsOf(await launchAs(SUB, 'ctx-run', 'link-a')).sessionId;
    const again = claimsOf(await launchAs(SUB, 'ctx-run', 'link-a')).sessionId;
    expect(again).toBe(first);
  });

  it('keeps a second activity on the same module separate, down to the simulator instance', async () => {
    const a = claimsOf(await launchAs(SUB, 'ctx-run', 'link-a'));
    const b = claimsOf(await launchAs(SUB, 'ctx-run', 'link-b'));
    expect(b.moduleId).toBe(activityB);
    expect(b.sessionId).not.toBe(a.sessionId);
    const sim = db()['cap-sim-state'] ?? [];
    const scopes = JSON.stringify(sim);
    expect(scopes).toContain(activityA);
    expect(scopes).toContain(activityB);
  });

  it('records completion under the activity, and the research record carries the module', async () => {
    const token = await launchAs(SUB, 'ctx-run', 'link-a');
    const { sessionId } = claimsOf(token);
    const r = await api(token, `/session/${sessionId}/complete`, 'POST', {
      evaluation: { overallScore: 90, dimensionRatings: [{ dimension: 'd', score: 90 }] },
      transcript: [{ role: 'assistant', content: 'Hello.' }],
    });
    expect(r.status).toBe(200);

    const learner = m.deriveLearnerKey(PLATFORM, SUB);
    expect(((await m.completionDb.get(learner, activityA)) as any)?.status).toBe('completed');
    expect(((await m.completionDb.get(learner, activityB)) as any)?.status).toBe('in_progress');
    expect(await m.completionDb.get(learner, SIM)).toBeFalsy();

    const evals = (db()['cap-evaluations'] ?? []).filter((e: any) => e.attemptId === sessionId);
    expect(evals).toHaveLength(1);
    expect(evals[0]).toMatchObject({ moduleId: activityA, recipeModuleId: SIM });
    expect(m.normalizeAttempt(evals[0])).toMatchObject({ moduleId: activityA, recipeModuleId: SIM });

    // The other activity's landing page is unaffected.
    const tokenB = await launchAs(SUB, 'ctx-run', 'link-b');
    const status = await (await api(tokenB, '/session/status')).json() as any;
    expect(status.status).not.toBe('completed');
  });

  it('uses the activity\'s thresholds, not the module\'s', async () => {
    const strict = (await moduleActivity('Strict section', { overallMin: 100, dimensionFloor: 100 })).body.activityId;
    await bindPlacement(strict, 'ctx-run', 'link-strict');
    const token = await launchAs('strict-student', 'ctx-run', 'link-strict');
    const { sessionId } = claimsOf(token);
    await api(token, `/session/${sessionId}/complete`, 'POST', {
      evaluation: { overallScore: 90, dimensionRatings: [{ dimension: 'd', score: 90 }] }, transcript: [],
    });
    const evals = (db()['cap-evaluations'] ?? []).filter((e: any) => e.attemptId === sessionId);
    expect(evals[0].evaluation.badgeAwarded).toBe(false);
  });

  it('launches a survey activity with no recipe, showing its title', async () => {
    const id = (await asInstructor('/admin/activities', 'POST', {
      source: 'survey', title: 'Mid-term check', description: 'A short survey.', surveyAddress: ADDRESS,
    })).body.activityId;
    await bindPlacement(id, 'ctx-run', 'link-survey');
    const token = await launchAs('survey-student', 'ctx-run', 'link-survey');
    const status = await (await api(token, '/session/status')).json() as any;
    expect(status.kind).toBe('survey');
    const recipe = await (await api(token, `/recipe/${id}`)).json() as any;
    expect(recipe).toMatchObject({ moduleId: id, moduleTitle: 'Mid-term check', moduleDescription: 'A short survey.' });
  });
});

describe('recipe lookups go through the activity', () => {
  it('no student service looks a recipe or parameters up by the session\'s activity ID', () => {
    const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
    for (const f of ['services/orchestrator/orchestratorService.ts', 'services/assessment/assessmentService.ts']) {
      const text = src(f);
      expect(text, f).not.toMatch(/getActiveRecipe\((?:session|existing|parent)\.moduleId/);
      expect(text, f).not.toMatch(/getParams\((?:session|existing|parent|ltiContext)\.moduleId/);
      expect(text, f).not.toMatch(/getActiveRecipe\(ltiContext\.moduleId/);
    }
  });
});
