/**
 * activityAdminService.ts — the Instructor → Activities page (WP8 part B, B2).
 *
 *   GET  /admin/activities              → { activities, legacy, modules, hosts, defaults }
 *   POST /admin/activities              → create from a published module or a Qualtrics survey
 *   PUT  /admin/activities/:id          → change title, description, thresholds, survey address
 *                                         (module and simulator/live only while no assignment uses it)
 *   POST /admin/activities/:id/retire   → { retired: boolean }
 *   POST /admin/activities/:id/adopt    → make a legacy module or survey an activity, keeping its ID
 *
 * Instructor role only (Kent, 2026-12-24). Every change is logged with who; a survey address is
 * logged by host only. Design: docs/decisions/2026-12-instructor-activities.md §4b.
 */
import { Request, Response } from 'express';
import { randomBytes } from 'crypto';
import { EVENTS, TEST_LIFECYCLE_MODULE_ID } from '@cap/shared';
import { moduleConfigDb, ModuleConfig, DEFAULT_THRESHOLDS } from '../../db/moduleConfigDb';
import { recipeDb } from '../../db/recipeDb';
import { bindingDb } from '../../db/bindingDb';
import { surveyAddressProblem, surveyHosts } from '../../config/surveyHosts';
import { logger } from '../eventLogger';
import { loadActivities, moduleChoices, surveyHostOf } from '../activity/activityCatalog';

const bad = (res: Response, status: number, code: string, message: string) =>
  void res.status(status).json({ error: { code, message } });
const actor = (req: Request) => ((req.session as any)?.email as string) ?? 'unknown';
const now = () => new Date().toISOString();

const ID = /^[a-z0-9][a-z0-9-]{2,62}$/;

/** How many placements open each activity. */
async function assignmentCounts(): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const r of await bindingDb.list()) if (r.activityId) counts.set(r.activityId, (counts.get(r.activityId) ?? 0) + 1);
  return counts;
}

function text(v: unknown, max: number): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= max ? s : null;
}

/** Optional text: empty is fine, too long is not (null). */
function note(v: unknown, max: number): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length <= max ? s : null;
}

function threshold(v: unknown, dflt: number): number | null {
  if (v === undefined || v === null || v === '') return dflt;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100 ? v : null;
}

/** A new ID from the title plus four random characters; never one in use by an activity or a module. */
async function newActivityId(title: string): Promise<string> {
  let base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '');
  if (base.length < 2) base = `activity${base ? `-${base}` : ''}`;
  const [configs, modules] = await Promise.all([moduleConfigDb.listConfigs(), recipeDb.listActiveModules()]);
  const taken = new Set([...configs.map(c => c.moduleId), ...modules.map(m => m.moduleId)]);
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 10; i++) {
    const tail = [...randomBytes(4)].map(b => alphabet[b % alphabet.length]).join('');
    const id = `${base}-${tail}`;
    if (!taken.has(id)) return id;
  }
  throw new Error('ACTIVITY_ID_EXHAUSTED');
}

/** Checks a module source; returns the problem, or the fields to store. */
async function moduleSource(recipeModuleId: unknown, activityKind: unknown)
  : Promise<{ problem: [string, string] } | { fields: Partial<ModuleConfig> }> {
  if (typeof recipeModuleId !== 'string' || !recipeModuleId)
    return { problem: ['BAD_MODULE', 'Choose a published module.'] };
  const choice = (await moduleChoices()).find(m => m.moduleId === recipeModuleId);
  if (!choice) return { problem: ['BAD_MODULE', 'That module is not published, or cannot back an activity.'] };
  if (!choice.complete) return { problem: ['MODULE_INCOMPLETE', 'That module has no check-in questions yet. An author must add them and publish it.'] };
  if (activityKind !== 'sim' && activityKind !== 'live') return { problem: ['BAD_KIND', 'Choose simulator or live SAP.'] };
  if (activityKind === 'sim' && !choice.simAvailable) return { problem: ['NO_SIMULATOR', 'That module has no simulator assignment, so it can only run on live SAP.'] };
  const moduleCfg = await moduleConfigDb.getConfig(recipeModuleId);
  return { fields: {
    recipeModuleId, activityKind,
    ...(activityKind === 'sim' ? { simAssignmentId: moduleCfg.simAssignmentId } : {}),
  } };
}

export async function listActivitiesHandler(_req: Request, res: Response): Promise<void> {
  const [{ activities, legacy }, modules, counts] = await Promise.all([loadActivities(), moduleChoices(), assignmentCounts()]);
  res.json({
    activities: activities.map(a => ({ ...a, assignments: counts.get(a.activityId) ?? 0, locked: (counts.get(a.activityId) ?? 0) > 0 })),
    legacy: legacy.map(l => ({ ...l, assignments: counts.get(l.moduleId) ?? 0 })),
    modules,
    hosts: surveyHosts(),
    defaults: DEFAULT_THRESHOLDS,
  });
}

/** The full survey address, for the edit form (the list carries the host only). */
export async function getActivityHandler(req: Request, res: Response): Promise<void> {
  const cfg = await moduleConfigDb.getConfig(req.params.id);
  if (!cfg.source) return bad(res, 404, 'NOT_FOUND', 'No such activity.');
  res.json({ activity: { activityId: cfg.moduleId, source: cfg.source, title: cfg.title ?? '', description: cfg.description ?? '',
    recipeModuleId: cfg.recipeModuleId ?? null, activityKind: cfg.activityKind ?? null, surveyAddress: cfg.surveyAddress ?? '',
    overallMin: cfg.overallMin, dimensionFloor: cfg.dimensionFloor, retired: !!cfg.retired } });
}

export async function createActivityHandler(req: Request, res: Response): Promise<void> {
  const b = req.body ?? {};
  const title = text(b.title, 200);
  // The description is a note for staff, and optional: students read the Canvas assignment's own
  // description, so CAP no longer shows this one to them.
  const description = note(b.description, 2000);
  const overallMin = threshold(b.overallMin, DEFAULT_THRESHOLDS.overallMin);
  const dimensionFloor = threshold(b.dimensionFloor, DEFAULT_THRESHOLDS.dimensionFloor);
  if (b.source !== 'module' && b.source !== 'survey') return bad(res, 400, 'BAD_SOURCE', 'Choose an authored module or a Qualtrics survey.');
  if (!title) return bad(res, 400, 'BAD_TITLE', 'Enter a title (at most 200 characters).');
  if (description === null) return bad(res, 400, 'BAD_DESCRIPTION', 'Notes for staff: at most 2000 characters.');
  if (overallMin === null || dimensionFloor === null) return bad(res, 400, 'BAD_THRESHOLD', 'Thresholds are whole numbers from 0 to 100.');

  let fields: Partial<ModuleConfig>;
  if (b.source === 'survey') {
    const problem = surveyAddressProblem(b.surveyAddress);
    if (problem) return bad(res, 400, 'BAD_SURVEY_ADDRESS', problem);
    fields = { activityKind: 'survey', surveyAddress: String(b.surveyAddress).trim() };
  } else {
    const r = await moduleSource(b.recipeModuleId, b.activityKind);
    if ('problem' in r) return bad(res, 400, r.problem[0], r.problem[1]);
    fields = r.fields;
  }

  const activityId = await newActivityId(title);
  const at = now();
  await moduleConfigDb.saveConfig({
    moduleId: activityId, source: b.source, title, description, overallMin, dimensionFloor, ...fields,
    createdAt: at, createdBy: actor(req), updatedAt: at, updatedBy: actor(req),
  } as ModuleConfig);
  logger.info(EVENTS.ACTIVITY_CREATED, { activityId, source: b.source, kind: fields.activityKind,
    ...(fields.recipeModuleId ? { recipeModuleId: fields.recipeModuleId } : {}),
    ...(fields.surveyAddress ? { surveyHost: surveyHostOf(fields.surveyAddress) } : {}), by: actor(req) });
  res.json({ activityId });
}

export async function updateActivityHandler(req: Request, res: Response): Promise<void> {
  const cfg = await moduleConfigDb.getConfig(req.params.id);
  if (!cfg.source) return bad(res, 404, 'NOT_FOUND', 'No such activity.');
  const b = req.body ?? {};
  const next: ModuleConfig = { ...cfg };
  const changed: string[] = [];

  if (b.title !== undefined) {
    const t = text(b.title, 200); if (!t) return bad(res, 400, 'BAD_TITLE', 'Enter a title (at most 200 characters).');
    if (t !== cfg.title) { next.title = t; changed.push('title'); }
  }
  if (b.description !== undefined) {
    const d = note(b.description, 2000); if (d === null) return bad(res, 400, 'BAD_DESCRIPTION', 'Notes for staff: at most 2000 characters.');
    if (d !== cfg.description) { next.description = d; changed.push('description'); }
  }
  for (const k of ['overallMin', 'dimensionFloor'] as const) {
    if (b[k] === undefined) continue;
    const v = threshold(b[k], cfg[k]); if (v === null) return bad(res, 400, 'BAD_THRESHOLD', 'Thresholds are whole numbers from 0 to 100.');
    if (v !== cfg[k]) { next[k] = v; changed.push(k); }
  }
  if (b.surveyAddress !== undefined) {
    if (cfg.source !== 'survey') return bad(res, 400, 'NOT_A_SURVEY', 'Only a survey activity has a survey address.');
    const problem = surveyAddressProblem(b.surveyAddress);
    if (problem) return bad(res, 400, 'BAD_SURVEY_ADDRESS', problem);
    const a = String(b.surveyAddress).trim();
    if (a !== cfg.surveyAddress) { next.surveyAddress = a; changed.push('surveyAddress'); }
  }
  const moduleChange = (b.recipeModuleId !== undefined && b.recipeModuleId !== cfg.recipeModuleId)
    || (b.activityKind !== undefined && b.activityKind !== cfg.activityKind);
  if (moduleChange) {
    if (cfg.source !== 'module' || !cfg.recipeModuleId)
      return bad(res, 400, 'NOT_CHANGEABLE', 'This activity\'s module cannot be changed. Add a new activity instead.');
    if (((await assignmentCounts()).get(cfg.moduleId) ?? 0) > 0)
      return bad(res, 409, 'ACTIVITY_IN_USE', 'An assignment already uses this activity, so its module and simulator/live setting are locked. Add a new activity instead.');
    const r = await moduleSource(b.recipeModuleId ?? cfg.recipeModuleId, b.activityKind ?? cfg.activityKind);
    if ('problem' in r) return bad(res, 400, r.problem[0], r.problem[1]);
    delete next.simAssignmentId;
    Object.assign(next, r.fields);
    changed.push('module');
  }
  if (!changed.length) { res.json({ ok: true, changed }); return; }
  next.updatedAt = now(); next.updatedBy = actor(req);
  await moduleConfigDb.saveConfig(next);
  logger.info(EVENTS.ACTIVITY_CHANGED, { activityId: cfg.moduleId, changed, by: actor(req) });
  res.json({ ok: true, changed });
}

export async function retireActivityHandler(req: Request, res: Response): Promise<void> {
  const cfg = await moduleConfigDb.getConfig(req.params.id);
  if (!cfg.source) return bad(res, 404, 'NOT_FOUND', 'No such activity.');
  if (typeof req.body?.retired !== 'boolean') return bad(res, 400, 'BAD_REQUEST', 'Say whether to retire it.');
  const retired = req.body.retired as boolean;
  const next: ModuleConfig = { ...cfg, updatedAt: now(), updatedBy: actor(req) };
  if (retired) next.retired = true; else delete next.retired;
  await moduleConfigDb.saveConfig(next);
  logger.info(EVENTS.ACTIVITY_RETIRED, { activityId: cfg.moduleId, retired, by: actor(req) });
  res.json({ ok: true });
}

export async function adoptActivityHandler(req: Request, res: Response): Promise<void> {
  const id = req.params.id;
  if (!ID.test(id) || id === TEST_LIFECYCLE_MODULE_ID) return bad(res, 400, 'BAD_MODULE', 'That module cannot become an activity.');
  const [cfg, recipe] = await Promise.all([moduleConfigDb.getConfig(id), recipeDb.getActiveRecipe(id)]);
  if (!recipe) return bad(res, 404, 'NOT_FOUND', 'No published module with that ID.');
  if (cfg.source) return bad(res, 409, 'ALREADY_ACTIVITY', 'That module is already an activity.');
  const source = cfg.activityKind === 'survey' ? 'survey' : 'module';
  const at = now();
  await moduleConfigDb.saveConfig({
    ...cfg, moduleId: id, source,
    title: recipe.moduleTitle, description: recipe.moduleDescription || recipe.moduleTitle,
    createdAt: at, createdBy: actor(req), updatedAt: at, updatedBy: actor(req),
  });
  logger.info(EVENTS.ACTIVITY_CREATED, { activityId: id, source, adopted: true, by: actor(req) });
  res.json({ activityId: id });
}
