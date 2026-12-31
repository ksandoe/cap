/**
 * checkpoints.test.ts — real-SAP activities: the framed WebGUI and checkpoint questions
 * (docs/decisions/2027-01-sap-webgui-activities.md).
 *
 * Guarantees:
 *   1. Answers are compared leniently where students differ harmlessly (number formats,
 *      case and spaces, leading zeros) and strictly otherwise.
 *   2. A real-SAP activity without per-student parameters takes no SAP pool account.
 *   3. The session gives the browser the WebGUI address from SAP_WEBGUI_URL (https only), and
 *      never an answer: not in the session, not in the recipe, not in the event log.
 *   4. POST /session/:id/checkpoint says right or wrong and counts attempts. Once right, it
 *      stays right. An unknown question, an empty or overlong answer, a question with no
 *      answer key, or a finished session is refused.
 *   5. "I have completed" passes only when every checkpoint is right; an activity with no
 *      checkpoints passes.
 *   6. An activity whose checkpoints lack answer keys is not offered (answers_missing).
 *   7. The five placeholder activities are seeded, valid and ready.
 *
 * Ephemeral port, local JSON store. No AWS, no SAP, no Canvas.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';

process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';
process.env.SESSION_JWT_SECRET = 'checkpoints-test-secret';
process.env.CAP_LOCAL_DB_FILE  = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-checkpoints-')), 'db.json');
process.env.FRONTEND_URL       = 'https://app.example.test';
process.env.SAP_WEBGUI_URL     = 'https://webgui.example.test/sap/bc/gui/sap/its/webgui';

const NAV = 'sap-navigation', SALES = 'sap-sales-process', FULFIL = 'sap-integrated-fulfillment';
const SCREEN_ANSWER = 'Display Sales Order: Initial Screen';

let server: Server;
let base = '';
let m: {
  createSession: (ctx: any) => Promise<{ sessionToken: string }>;
  sessionDb: typeof import('../db/sessionDb')['sessionDb'];
  answerKeyDb: typeof import('../db/answerKeyDb')['answerKeyDb'];
  cp: typeof import('../services/activity/checkpoints');
  catalog: typeof import('../services/activity/activityCatalog');
  webgui: typeof import('../config/webgui');
  shared: typeof import('@cap/shared');
};

beforeAll(async () => {
  const { app } = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  seedLocalStore();
  m = {
    createSession: (await import('../services/orchestrator/orchestratorService')).createSession as any,
    sessionDb:   (await import('../db/sessionDb')).sessionDb,
    answerKeyDb: (await import('../db/answerKeyDb')).answerKeyDb,
    cp:      await import('../services/activity/checkpoints'),
    catalog: await import('../services/activity/activityCatalog'),
    webgui:  await import('../config/webgui'),
    shared:  await import('@cap/shared'),
  };
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => { server?.close(); });

const db = () => JSON.parse(fs.readFileSync(process.env.CAP_LOCAL_DB_FILE!, 'utf8'));
const sessionIdOf = (t: string) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).sessionId;
let learners = 0;
async function start(moduleId: string) {
  const { sessionToken } = await m.createSession({
    canvasUuid: `learner-${++learners}`, ltiContextId: 'ctx', ltiResourceLinkId: `link-${learners}`,
    agsEndpoint: 'x', lisResultSourcedId: 'y', moduleId,
  });
  return { token: sessionToken, id: sessionIdOf(sessionToken) };
}
async function call(token: string, method: string, p: string, body?: unknown) {
  const r = await fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
const answer = (s: { token: string; id: string }, blockId: string, a: unknown) =>
  call(s.token, 'POST', `/session/${s.id}/checkpoint`, { blockId, answer: a });
async function verify(s: { token: string; id: string }) {
  expect((await call(s.token, 'POST', `/session/${s.id}/verify-sap`)).status).toBe(200);
  for (let i = 0; i < 50; i++) {
    const r = await call(s.token, 'GET', `/session/${s.id}/verify-status`);
    if (r.body.status !== 'SAP_PENDING') return r.body;
    await new Promise(res => setTimeout(res, 20));
  }
  throw new Error('verification never finished');
}

describe('comparing answers', () => {
  const num = { blockId: 'n', type: 'checkpoint', prompt: 'p', answerType: 'number' } as const;
  const txt = { blockId: 't', type: 'checkpoint', prompt: 'p', answerType: 'text' } as const;
  const ch  = { blockId: 'c', type: 'checkpoint', prompt: 'p', answerType: 'choice',
    options: [{ optionId: 'a', label: 'A' }, { optionId: 'b', label: 'B' }] } as const;

  it('reads numbers in US and European formats, with currency and spaces', () => {
    const key = { type: 'number', value: 1234.56 } as const;
    for (const a of ['1234.56', '1,234.56', '1.234,56', '$1,234.56', ' 1 234,56 USD', '1234,56', '1234.559'])
      expect(m.cp.answerMatches(key, num as any, a), a).toBe(true);
    for (const a of ['1234.5', '12345.6', 'abc', '', '1234.58'])
      expect(m.cp.answerMatches(key, num as any, a), a).toBe(false);
  });

  it('accepts either reading of a lone separator before three digits', () => {
    expect(m.cp.parseNumbers('1,234').sort()).toEqual([1.234, 1234]);
    expect(m.cp.answerMatches({ type: 'number', value: 1234 }, num as any, '1.234')).toBe(true);
    expect(m.cp.answerMatches({ type: 'number', value: 1.5 }, num as any, '1,500')).toBe(true);
    expect(m.cp.answerMatches({ type: 'number', value: 10 }, num as any, '10.000,00')).toBe(false);
  });

  it('honors a tolerance and a sign', () => {
    expect(m.cp.answerMatches({ type: 'number', value: 100, tolerance: 0.5 }, num as any, '100.4')).toBe(true);
    expect(m.cp.answerMatches({ type: 'number', value: 100, tolerance: 0.5 }, num as any, '100.6')).toBe(false);
    expect(m.cp.answerMatches({ type: 'number', value: -5 }, num as any, '-5')).toBe(true);
    expect(m.cp.answerMatches({ type: 'number', value: 5 }, num as any, '-5')).toBe(false);
  });

  it('compares text without case or extra spaces, and digits without leading zeros', () => {
    const key = { type: 'text' as const, accept: ['Display Sales Order', '0000012345'] };
    for (const a of ['display sales order', '  Display   Sales Order ', '12345', '012345'])
      expect(m.cp.answerMatches(key, txt as any, a), a).toBe(true);
    for (const a of ['Display Sales', '123450', 'Display Sales Order!'])
      expect(m.cp.answerMatches(key, txt as any, a), a).toBe(false);
  });

  it('matches a choice by its option ID only, and never a key of the wrong type', () => {
    expect(m.cp.answerMatches({ type: 'choice', optionId: 'b' }, ch as any, 'b')).toBe(true);
    expect(m.cp.answerMatches({ type: 'choice', optionId: 'b' }, ch as any, 'B')).toBe(false);
    expect(m.cp.answerMatches({ type: 'choice', optionId: 'z' }, ch as any, 'z')).toBe(false);
    expect(m.cp.answerMatches({ type: 'number', value: 1 }, txt as any, '1')).toBe(false);
  });
});

describe('the WebGUI address', () => {
  it('is https only (http for localhost), from configuration', () => {
    expect(m.webgui.parseWebguiUrl('https://h.example.test/x')).toBe('https://h.example.test/x');
    expect(m.webgui.parseWebguiUrl('http://localhost:8000/x')).toBe('http://localhost:8000/x');
    for (const bad of ['http://h.example.test/x', 'javascript:alert(1)', 'not a url', '', undefined])
      expect(m.webgui.parseWebguiUrl(bad as any), String(bad)).toBeNull();
    expect(m.webgui.webguiUrl({} as any)).toBeNull();
  });
});

describe('a real-SAP session', () => {
  it('takes no SAP pool account when the activity has no parameters', async () => {
    const inUse = () => db()['cap-sap-pool'].filter((a: any) => a.status === 'in_use').length;
    const before = inUse();
    const s = await start(SALES);
    const stored = await m.sessionDb.getSession(s.id) as any;
    expect(stored.sapUsername).toBeUndefined();
    expect(stored.parameters).toEqual({});
    expect(stored.activityKind).toBe('live');
    expect(inUse()).toBe(before);
  });

  it('still takes one for an activity with parameters', async () => {
    const inUse = () => db()['cap-sap-pool'].filter((a: any) => a.status === 'in_use').length;
    const before = inUse();
    const s = await start('demo-sales-process');
    expect((await m.sessionDb.getSession(s.id) as any).sapUsername).toBeTruthy();
    expect(inUse()).toBe(before + 1);
  });

  it('gives the browser the WebGUI address and never an answer', async () => {
    const s = await start(NAV);
    expect((await answer(s, 'cp-nav-screen', SCREEN_ANSWER)).body.correct).toBe(true);
    const session = await call(s.token, 'GET', `/session/${s.id}`);
    expect(session.body.webguiUrl).toBe(process.env.SAP_WEBGUI_URL);
    expect(session.body.checkpoints['cp-nav-screen']).toMatchObject({ correct: true, attempts: 1 });
    expect(JSON.stringify(session.body)).not.toContain(SCREEN_ANSWER);
    const recipe = await call(s.token, 'GET', `/recipe/${NAV}`);
    expect(recipe.status).toBe(200);
    expect(m.shared.checkpointBlocks(recipe.body)).toHaveLength(3);
    expect(JSON.stringify(recipe.body)).not.toContain(SCREEN_ANSWER);
    expect(JSON.stringify(recipe.body)).not.toMatch(/"accept"|"answers"/);
  });

  it('gives a null address when SAP_WEBGUI_URL is not https', async () => {
    const saved = process.env.SAP_WEBGUI_URL;
    process.env.SAP_WEBGUI_URL = 'http://webgui.example.test/';
    try {
      const s = await start(SALES);
      expect((await call(s.token, 'GET', `/session/${s.id}`)).body.webguiUrl).toBeNull();
    } finally { process.env.SAP_WEBGUI_URL = saved; }
  });
});

describe('POST /session/:id/checkpoint', () => {
  it('says right or wrong, counts attempts, and keeps a right answer right', async () => {
    const s = await start(SALES);
    expect((await answer(s, 'cp-sales-net', '999')).body).toEqual({ correct: false, attempts: 1 });
    expect((await answer(s, 'cp-sales-net', '1,000.00')).body).toEqual({ correct: true, attempts: 2 });
    expect((await answer(s, 'cp-sales-net', '5')).body).toEqual({ correct: true, attempts: 2 });
    const stored = await m.sessionDb.getSession(s.id) as any;
    expect(stored.checkpoints['cp-sales-net']).toMatchObject({ correct: true, attempts: 2 });
    expect(stored.checkpoints['cp-sales-net'].correctAt).toBeTruthy();
  });

  it('never logs the answer typed', async () => {
    const s = await start(NAV);
    const spy = vi.spyOn(console, 'log');
    try {
      await answer(s, 'cp-nav-screen', 'A wrong guess 4711');
      await answer(s, 'cp-nav-screen', SCREEN_ANSWER);
      const logged = JSON.stringify(spy.mock.calls);
      expect(logged).toContain('CHECKPOINT_ANSWERED');
      expect(logged).not.toContain('4711');
      expect(logged).not.toContain(SCREEN_ANSWER);
    } finally { spy.mockRestore(); }
  });

  it('refuses an unknown question, an empty or overlong answer, and a non-string', async () => {
    const s = await start(SALES);
    expect((await answer(s, 'cp-nope', '1')).status).toBe(404);
    expect((await answer(s, 'cp-nav-menu', 'logistics')).status).toBe(404);   // another activity's
    expect((await answer(s, 'cp-sales-net', '   ')).status).toBe(400);
    expect((await answer(s, 'cp-sales-net', '1'.repeat(201))).status).toBe(400);
    expect((await answer(s, 'cp-sales-net', 1000)).status).toBe(400);
    expect((await m.sessionDb.getSession(s.id) as any).checkpoints).toBeUndefined();
  });

  it('refuses a question with no answer key, or a key of the wrong type, without counting it', async () => {
    const s = await start(SALES);
    const saved = await m.answerKeyDb.get(SALES);
    try {
      await m.answerKeyDb.put({ moduleId: SALES, answers: {} });
      const r = await answer(s, 'cp-sales-net', '1000');
      expect(r.status).toBe(503);
      expect(r.body.error.code).toBe('CHECKPOINT_NOT_CONFIGURED');
      await m.answerKeyDb.put({ moduleId: SALES, answers: { 'cp-sales-net': { type: 'text', accept: ['1000'] } } });
      expect((await answer(s, 'cp-sales-net', '1000')).status).toBe(503);
      expect((await m.sessionDb.getSession(s.id) as any).checkpoints).toBeUndefined();
    } finally { await m.answerKeyDb.put(saved!); }
  });

  it('refuses a finished session', async () => {
    const s = await start(SALES);
    await m.sessionDb.updateSession(s.id, { state: 'COMPLETED' });
    expect((await answer(s, 'cp-sales-net', '1000')).status).toBe(409);
  });

  it('refuses another session\'s id', async () => {
    const a = await start(SALES), b = await start(SALES);
    const r = await call(a.token, 'POST', `/session/${b.id}/checkpoint`, { blockId: 'cp-sales-net', answer: '1000' });
    expect(r.status).toBe(403);
    expect((await m.sessionDb.getSession(b.id) as any).checkpoints).toBeUndefined();
  });
});

describe('"I have completed" on a real-SAP activity', () => {
  it('passes only once every checkpoint is right, naming the ones still open', async () => {
    const s = await start(NAV);
    await answer(s, 'cp-nav-menu', 'logistics');
    let r = await verify(s);
    expect(r.status).toBe('LEARNING');
    expect(r.sapVerificationError.items.map((i: any) => i.key).sort()).toEqual(['cp-nav-screen', 'cp-nav-tcode']);
    expect(JSON.stringify(r)).not.toContain(SCREEN_ANSWER);

    await answer(s, 'cp-nav-screen', 'display sales order');
    await answer(s, 'cp-nav-tcode', 'va03');
    r = await verify(s);
    expect(r.status).toBe('SAP_VERIFIED');
    expect((await m.sessionDb.getSession(s.id) as any).phaseReached).toBe(3);
  });

  it('passes an activity with no checkpoints', async () => {
    const s = await start(FULFIL);
    expect((await verify(s)).status).toBe('SAP_VERIFIED');
  });
});

describe('the activity catalog', () => {
  it('seeds the five placeholders as ready live activities with valid check-in questions', async () => {
    const { activities } = await m.catalog.loadActivities();
    const { SAP_PLACEHOLDER_MODULE_IDS } = await import('../db/seeds/sapPlaceholders');
    for (const id of SAP_PLACEHOLDER_MODULE_IDS) {
      const a = activities.find(x => x.activityId === id);
      expect(a, id).toBeTruthy();
      expect(a!.status, id).toBe('ready');
      expect(a!.activityKind, id).toBe('live');
    }
    const recipes = db()['cap-recipes'].filter((r: any) => (SAP_PLACEHOLDER_MODULE_IDS as readonly string[]).includes(r.moduleId));
    for (const r of recipes) {
      expect(m.shared.validateCheckinQuestions(r.checkinQuestions), r.moduleId).toEqual([]);
      expect(m.shared.usesWebgui(r), r.moduleId).toBe(true);
      const ids = r.steps.flatMap((s: any) => s.blocks.map((b: any) => b.blockId));
      expect(new Set(ids).size, `${r.moduleId} block IDs are unique`).toBe(ids.length);
    }
  });

  it('marks an activity whose checkpoints lack answer keys answers_missing, and does not offer it', async () => {
    const saved = await m.answerKeyDb.get(NAV);
    try {
      await m.answerKeyDb.put({ moduleId: NAV, answers: { 'cp-nav-menu': saved!.answers['cp-nav-menu'] } });
      const { activities } = await m.catalog.loadActivities();
      expect(activities.find(a => a.activityId === NAV)!.status).toBe('answers_missing');
      expect((await m.catalog.offeredActivities()).some(a => a.moduleId === NAV)).toBe(false);
      expect((await m.catalog.offeredActivities()).some(a => a.moduleId === SALES)).toBe(true);
    } finally { await m.answerKeyDb.put(saved!); }
    expect((await m.catalog.loadActivities()).activities.find(a => a.activityId === NAV)!.status).toBe('ready');
  });
});
