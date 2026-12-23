/**
 * surveyAdminService.ts — survey activities in the admin app (work package 7, S2).
 *
 *   GET  /admin/surveys → { surveys: [{ moduleId, moduleTitle, moduleDescription, surveyAddress }], hosts }
 *   POST /admin/surveys → { moduleId, moduleTitle, moduleDescription, surveyAddress } create or update
 *
 * A survey activity is a published recipe with only a title and description (no steps, no
 * conversation) plus a module config of kind 'survey' holding the address. The address must be
 * https on a host in SURVEY_HOST_ALLOWLIST. An existing activity of another kind is never turned
 * into a survey. Authors only (they create activities); each save is logged with who.
 */
import { Request, Response } from 'express';
import { recipeDb } from '../../db/recipeDb';
import { moduleConfigDb } from '../../db/moduleConfigDb';
import { surveyAddressProblem, surveyHosts } from '../../config/surveyHosts';
import { logger } from '../eventLogger';
import { EVENTS } from '@cap/shared';

const bad = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });
const actor = (req: Request) => ((req.session as any)?.email as string) ?? 'unknown';
const MODULE_ID = /^[a-z0-9][a-z0-9-]{2,62}$/;

export async function listSurveys(_req: Request, res: Response): Promise<void> {
  const modules = await recipeDb.listActiveModules();
  const surveys = [];
  for (const m of modules) {
    const cfg = await moduleConfigDb.getConfig(m.moduleId);
    if (cfg.activityKind !== 'survey') continue;
    const recipe = await recipeDb.getActiveRecipe(m.moduleId);
    surveys.push({
      moduleId: m.moduleId, moduleTitle: recipe?.moduleTitle ?? m.moduleTitle,
      moduleDescription: recipe?.moduleDescription ?? '', surveyAddress: cfg.surveyAddress ?? '',
    });
  }
  res.json({ surveys, hosts: surveyHosts() });
}

export async function saveSurvey(req: Request, res: Response): Promise<void> {
  const { moduleId, moduleTitle, moduleDescription, surveyAddress } = req.body ?? {};
  if (typeof moduleId !== 'string' || !MODULE_ID.test(moduleId))
    return void bad(res, 400, 'BAD_MODULE_ID', 'Activity ID: 3 to 63 lower-case letters, digits or hyphens, starting with a letter or digit.');
  const title = typeof moduleTitle === 'string' ? moduleTitle.trim() : '';
  const description = typeof moduleDescription === 'string' ? moduleDescription.trim() : '';
  if (!title || title.length > 200) return void bad(res, 400, 'BAD_TITLE', 'Enter a title (at most 200 characters).');
  if (!description || description.length > 2000) return void bad(res, 400, 'BAD_DESCRIPTION', 'Enter a description (at most 2000 characters).');
  const problem = surveyAddressProblem(surveyAddress);
  if (problem) return void bad(res, 400, 'BAD_SURVEY_ADDRESS', problem);

  const [existing, cfg] = await Promise.all([recipeDb.getActiveRecipe(moduleId), moduleConfigDb.getConfig(moduleId)]);
  if (existing && cfg.activityKind !== 'survey')
    return void bad(res, 409, 'NOT_A_SURVEY', 'An activity with this ID already exists and is not a survey.');

  const address = (surveyAddress as string).trim();
  if (!existing || existing.moduleTitle !== title || existing.moduleDescription !== description) {
    await recipeDb.saveRecipe({
      moduleId, moduleTitle: title, moduleDescription: description,
      learningOutcomes: [], keyConcepts: [], parameters: [], steps: [],
      probingRules: [], vagueAnswerTriggers: [], backgroundDocs: [],
    });
  }
  await moduleConfigDb.saveConfig({
    ...cfg, moduleId, activityKind: 'survey', surveyAddress: address,
    updatedAt: new Date().toISOString(), updatedBy: actor(req),
  });
  logger.info(EVENTS.SURVEY_SAVED, { moduleId, created: !existing, by: actor(req) });
  res.json({ survey: { moduleId, moduleTitle: title, moduleDescription: description, surveyAddress: address } });
}
