/**
 * checkinAuthoring.test.ts — check-in questions are made during authoring (WP8 part A,
 * docs/decisions/2026-12-instructor-activities.md §3).
 *
 * Guarantees:
 *   1. Generating a module also drafts its check-in questions, unless the draft already
 *      has some; a failed check-in call still returns the rest of the draft.
 *   2. A module without valid check-in questions is incomplete: a launch of it creates
 *      nothing (no session, no SAP account), the setup page and the Assignments page do
 *      not offer it, and the author's list marks it.
 *   3. No student path calls the model for check-in questions.
 *
 * A fake model server stands in for OpenAI and counts every call, so "no model call" is
 * checked directly. Runs against the JSON-file store, no AWS and no real model.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http, { type Server } from 'http';

const DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-checkin-authoring-')), 'db.json');
process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';
process.env.SESSION_JWT_SECRET = 'checkin-authoring-secret';
process.env.CAP_LOCAL_DB_FILE  = DB_FILE;
process.env.LLM_MODE           = 'openai';
process.env.OPENAI_API_KEY     = 'test-key';

const BARE = 'bare-module';   // published without check-in questions (as before WP8)

// ── The fake model ────────────────────────────────────────────────────────────
const calls: string[] = [];          // 'recipe' | 'checkin' | 'other', in order
let failCheckin = false;
const RECIPE = {
  moduleTitle: 'Procure to Pay', moduleDescription: 'Students buy materials from a vendor.',
  learningOutcomes: ['Describe a purchase order.', 'Explain a goods receipt.'],
  keyConcepts: [{ term: 'Purchase order', definition: 'A request to a vendor.' }],
  probingRules: [{ trigger: 'names a step only', followUp: 'ask why' }],
  vagueAnswerTriggers: ['Describes a step without its purpose.'],
  toneGuidance: 'Patient.',
};
const CHECKIN = { questions: [
  { questionKey: 'Work Experience!', questionText: 'Briefly describe your work experience.', responseType: 'short_text', theme: 'past' },
  { questionKey: 'comfort', questionText: 'How comfortable are you?', responseType: 'likert', theme: 'present',
    options: { 1: 'Not at all', 2: '', 3: '', 4: '', 5: 'Very' } },
  { questionKey: 'comfort', questionText: 'Where might you see this again?', responseType: 'essay', theme: 'later' },
] };
let model: Server;

let app: Server;
let base: string;
let mods: {
  recipeDb: typeof import('../db/recipeDb')['recipeDb'];
  draftDb: typeof import('../db/draftDb')['draftDb'];
  sessionDb: typeof import('../db/sessionDb')['sessionDb'];
  authoring: typeof import('../services/admin/authoringService');
  orchestrator: typeof import('../services/orchestrator/orchestratorService');
  recipeService: typeof import('../services/assessment/recipeService');
  bindingService: typeof import('../services/admin/bindingService');
  setupPage: typeof import('../services/lti/setupPage');
  readiness: typeof import('../services/assessment/moduleReadiness');
};

beforeAll(async () => {
  model = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const system: string = JSON.parse(body).messages?.[0]?.content ?? '';
      const kind = system.includes('check-in survey questions') ? 'checkin'
        : system.includes('assessment recipe') ? 'recipe' : 'other';
      calls.push(kind);
      if (kind === 'checkin' && failCheckin) { res.writeHead(500); res.end('{}'); return; }
      const content = JSON.stringify(kind === 'checkin' ? CHECKIN : kind === 'recipe' ? RECIPE : {});
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise<void>(r => model.listen(0, '127.0.0.1', () => r()));
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(model.address() as any).port}`;

  const { app: express } = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  seedLocalStore();
  mods = {
    recipeDb:       (await import('../db/recipeDb')).recipeDb,
    draftDb:        (await import('../db/draftDb')).draftDb,
    sessionDb:      (await import('../db/sessionDb')).sessionDb,
    authoring:      await import('../services/admin/authoringService'),
    orchestrator:   await import('../services/orchestrator/orchestratorService'),
    recipeService:  await import('../services/assessment/recipeService'),
    bindingService: await import('../services/admin/bindingService'),
    setupPage:      await import('../services/lti/setupPage'),
    readiness:      await import('../services/assessment/moduleReadiness'),
  };
  await mods.recipeDb.saveRecipe({
    moduleId: BARE, moduleTitle: 'Bare module', moduleDescription: 'No check-in.',
    learningOutcomes: ['One.', 'Two.'], keyConcepts: [], parameters: [], steps: [],
    probingRules: [], vagueAnswerTriggers: [], backgroundDocs: [],
  } as any);
  app = express.listen(0);
  base = `http://127.0.0.1:${(app.address() as any).port}`;
});

afterAll(() => { app?.close(); model?.close(); });
beforeEach(() => { calls.length = 0; failCheckin = false; });

/** Run a handler with a stub response. */
async function run(handler: (req: any, res: any) => Promise<void>, req: any): Promise<{ status: number; body: any }> {
  let status = 200; let body: any;
  const res: any = { status(c: number) { status = c; return res; }, json(b: any) { body = b; return res; } };
  await handler(req, res);
  return { status, body };
}

async function newDraft(id: string, data: any = {}) {
  await mods.draftDb.put({ draftId: id, title: 'Untitled', sections: { basics: 'todo', outcomes: 'todo',
    concepts: 'todo', activity: 'todo', conversation: 'todo' }, data, sourceMaterials: [], aiFields: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as any);
}

const generate = (draftId: string) => run(mods.authoring.generate,
  { body: { materials: [{ label: 'notes', text: 'Buying from vendors.' }], answers: {}, draftId } });

const pool = () => (JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))['cap-sap-pool'] ?? [])
  .map((a: any) => `${a.sapUsername}:${a.status}`).join(',');

const launch = (learner: string, moduleId: string) => mods.orchestrator.createSession({
  canvasUuid: learner, ltiContextId: 'ctx', ltiResourceLinkId: `link-${moduleId}`,
  agsEndpoint: 'x', lisResultSourcedId: 'y', moduleId,
});

// ── 1. Generating a module drafts its check-in ────────────────────────────────
describe('generating a module', () => {
  it('also drafts the check-in questions, cleaned up and marked as AI-written', async () => {
    await newDraft('gen-1');
    const r = await generate('gen-1');
    expect(r.status).toBe(200);
    expect(calls).toEqual(['recipe', 'checkin']);
    expect(r.body.checkinDrafted).toBe(true);
    const q = r.body.draft.data.checkinQuestions;
    expect(q.map((x: any) => x.questionKey)).toEqual(['work_experience', 'comfort', 'comfort_2']);
    expect(q[1].options).toEqual(['Not at all', '2', '3', '4', 'Very']);     // object form, blanks filled
    expect(q[2]).toEqual({ questionKey: 'comfort_2', questionText: 'Where might you see this again?', responseType: 'short_text' });
    expect(r.body.draft.aiFields).toContain('checkinQuestions');
    expect((await mods.draftDb.get('gen-1'))!.data.checkinQuestions).toHaveLength(3);
  });

  it('keeps check-in questions the author already has', async () => {
    const mine = [{ questionKey: 'mine', questionText: 'My own question.', responseType: 'short_text', theme: 'past' }];
    await newDraft('gen-2', { checkinQuestions: mine });
    const r = await generate('gen-2');
    expect(calls).toEqual(['recipe']);
    expect(r.body.draft.data.checkinQuestions).toEqual(mine);
    expect(r.body.draft.aiFields).not.toContain('checkinQuestions');
  });

  it('still returns the draft when the check-in call fails', async () => {
    failCheckin = true;
    await newDraft('gen-3');
    const r = await generate('gen-3');
    expect(r.status).toBe(200);
    expect(calls).toEqual(['recipe', 'checkin']);
    expect(r.body.checkinDrafted).toBe(false);
    expect(r.body.draft.data.moduleTitle).toBe('Procure to Pay');
    expect(r.body.draft.data.checkinQuestions).toBeUndefined();
  });
});

// ── 2. Incomplete modules ─────────────────────────────────────────────────────
describe('a module without check-in questions', () => {
  it('is incomplete; surveys, the lifecycle test and modules with questions are ready', async () => {
    expect(await mods.readiness.moduleReady(BARE)).toBe(false);
    expect(await mods.readiness.moduleReady('no-such-module')).toBe(false);
    expect(await mods.readiness.moduleReady('sim-sales-process')).toBe(true);
    expect(await mods.readiness.moduleReady('demo-sales-process')).toBe(true);
    expect(await mods.readiness.moduleReady('lifecycle-test')).toBe(true);
  });

  it('is also incomplete when its stored questions fail validation', async () => {
    const current = await mods.recipeDb.getActiveRecipe(BARE);
    await mods.recipeDb.saveRecipe({ ...current!, checkinQuestions: [
      { questionKey: 'q1', questionText: '', responseType: 'short_text' }] } as any);
    try {
      expect(await mods.readiness.moduleReady(BARE)).toBe(false);
    } finally {
      const { checkinQuestions, ...without } = (await mods.recipeDb.getActiveRecipe(BARE))!;
      await mods.recipeDb.saveRecipe(without as any);
    }
  });

  it('does not start: no session, no SAP account, nothing taken', async () => {
    const before = pool();
    await expect(launch('learner-bare', BARE)).rejects.toBeInstanceOf(mods.readiness.ActivityNotReady);
    expect(await mods.sessionDb.findActiveSession('learner-bare', BARE)).toBeFalsy();
    expect(pool()).toBe(before);
    expect(calls).toEqual([]);
  });

  it('is not offered on the setup page', async () => {
    const html = await mods.setupPage.renderPicker('ticket', {
      platformKey: 'iss|dep', linkKey: 'ctx-setup|link-setup', titles: {}, testMode: false,
    } as any);
    expect(html).toContain('value="sim-sales-process"');
    expect(html).not.toContain(`value="${BARE}"`);
  });

  it('is not offered on the Assignments page and cannot be chosen there', async () => {
    const list = await run(mods.bindingService.listBindingsHandler, {});
    const offered = list.body.activities.map((a: any) => a.moduleId);
    expect(offered).toContain('sim-sales-process');
    expect(offered).not.toContain(BARE);
    const bind = await run(mods.bindingService.bindHandler,
      { body: { platformKey: 'iss|dep', linkKey: 'ctx|link', activityId: BARE }, session: { email: 'i@cap.local' } });
    expect(bind.status).toBe(400);
    expect(bind.body.error.code).toBe('ACTIVITY_NOT_READY');
  });

  it("is marked incomplete in the author's list, and a version with questions clears the mark", async () => {
    const active = async () => (await run(mods.recipeService.listAllRecipes, {})).body.recipes
      .filter((r: any) => r.moduleId === BARE && r.isActive);
    expect((await active())[0].incomplete).toBe(true);
    const sim = (await run(mods.recipeService.listAllRecipes, {})).body.recipes
      .find((r: any) => r.moduleId === 'sim-sales-process' && r.isActive);
    expect(sim.incomplete).toBeUndefined();

    const current = await mods.recipeDb.getActiveRecipe(BARE);
    await mods.recipeDb.saveRecipe({ ...current!, checkinQuestions: [
      { questionKey: 'q1', questionText: 'Describe your experience.', responseType: 'short_text', theme: 'past' }] });
    try {
      expect((await active())[0].incomplete).toBeUndefined();
      expect(await mods.readiness.moduleReady(BARE)).toBe(true);
    } finally {
      const { checkinQuestions, ...without } = (await mods.recipeDb.getActiveRecipe(BARE))!;
      await mods.recipeDb.saveRecipe(without as any);
    }
    expect(await mods.readiness.moduleReady(BARE)).toBe(false);
  });

  it('cannot be published from the wizard or saved through the recipe API', async () => {
    await newDraft('pub-1', { moduleId: 'pub-1', moduleTitle: 'P', moduleDescription: 'D',
      learningOutcomes: ['One.', 'Two.'],
      steps: [{ stepId: 's', stepNumber: 1, title: 'S', description: 'D',
        blocks: [{ blockId: 'b', type: 'rich_text', body: 'x' }], outcomeTagIndices: [], understandingNote: '' }] });
    const pub = await run(mods.authoring.publishDraft, { params: { id: 'pub-1' } });
    expect(pub.status).toBe(422);
    expect(pub.body.error.messages).toContain(mods.authoring.CHECKIN_REQUIRED);
    const saved = await run(mods.recipeService.upsertRecipe, { body: { moduleId: 'pub-2', moduleTitle: 'P', steps: [] } });
    expect(saved.status).toBe(400);
    expect(saved.body.error).toBe('CHECKIN_REQUIRED');
  });
});

// ── 3. No model call for students ─────────────────────────────────────────────
describe('a student at check-in', () => {
  it('gets the fixed questions with no model call', async () => {
    const { sessionToken } = await launch('learner-ok', 'sim-sales-process');
    const r = await fetch(`${base}/assessment/checkin-questions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` }, body: '{}' });
    expect(r.status).toBe(200);
    expect((await r.json() as any).fixed).toBe(true);
    expect(calls).toEqual([]);
  });

  it('gets 409 CHECKIN_NOT_READY, not generated questions, if the module lost them after the start', async () => {
    const { sessionToken } = await launch('learner-lost', 'demo-sales-process');
    const current = await mods.recipeDb.getActiveRecipe('demo-sales-process');
    const { checkinQuestions, ...without } = current!;
    await mods.recipeDb.saveRecipe(without as any);
    try {
      const r = await fetch(`${base}/assessment/checkin-questions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` }, body: '{}' });
      expect(r.status).toBe(409);
      expect((await r.json() as any).error).toBe('CHECKIN_NOT_READY');
      expect(calls).toEqual([]);
    } finally {
      await mods.recipeDb.saveRecipe({ ...current!, checkinQuestions });
    }
  });
});
