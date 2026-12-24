/**
 * recipeService.ts — Instructional recipe CRUD (authoring mode)
 * Recipes are stored in cap-recipes DynamoDB table.
 */
import { Request, Response } from 'express';
import { recipeDb } from '../../db/recipeDb';
import { compileContext } from './contextCompiler';
import { callModel, extractJson } from './llmProvider';
import { LLM_MODE }       from '../../config/env';
import { mockCheckinQuestions } from './mockAi';
import { moduleConfigDb, recipeIdOf } from '../../db/moduleConfigDb';
import { needsCheckin, hasValidCheckin } from './moduleReadiness';
import { normalizeCheckinOptions, validateCheckinQuestions, cleanCheckinQuestions } from '@cap/shared';

/** Admin: the active recipe of a module, by module ID (authoring). */
export async function getRecipe(req: Request, res: Response): Promise<void> {
  const recipe = await recipeDb.getActiveRecipe(req.params.moduleId);
  if (!recipe) { res.status(404).json({ error: 'RECIPE_NOT_FOUND' }); return; }
  res.json(recipe);
}

/**
 * Student: GET /recipe/:activityId — the recipe the activity uses (WP8 part B). The ID is an
 * activity: its module's active recipe is returned with the activity's title and description in
 * place of the module's. A survey activity made on the Activities page has no recipe; it gets a
 * minimal one holding its title and description, which is all the landing page reads.
 */
export async function getActivityRecipe(req: Request, res: Response): Promise<void> {
  const activityId = req.params.moduleId;
  const cfg = await moduleConfigDb.getConfig(activityId);
  const recipe = await recipeDb.getActiveRecipe(recipeIdOf(cfg, activityId));
  const title = cfg.title?.trim();
  const description = cfg.description?.trim();
  if (!recipe) {
    if (cfg.source !== 'survey' || !title) { res.status(404).json({ error: 'RECIPE_NOT_FOUND' }); return; }
    res.json({ moduleId: activityId, moduleTitle: title, moduleDescription: description ?? '',
      learningOutcomes: [], keyConcepts: [], parameters: [], steps: [], probingRules: [], vagueAnswerTriggers: [] });
    return;
  }
  res.json({
    ...recipe,
    moduleId: activityId,
    ...(title ? { moduleTitle: title } : {}),
    ...(description ? { moduleDescription: description } : {}),
  });
}

/**
 * GET /recipe — all recipe versions across modules (Admin App list page). An active version
 * that needs check-in questions and has no valid ones carries `incomplete: true` (WP8 part A):
 * it is not offered to instructors and does not start for students until fixed.
 */
export async function listAllRecipes(_req: Request, res: Response): Promise<void> {
  const recipes = await recipeDb.listAllRecipes();
  const out = await Promise.all(recipes.map(async (r: any) => {
    if (!r.isActive) return r;
    const incomplete = needsCheckin(r.moduleId, await moduleConfigDb.getConfig(r.moduleId)) && !hasValidCheckin(r);
    return incomplete ? { ...r, incomplete: true } : r;
  }));
  res.json({ recipes: out });
}

export async function upsertRecipe(req: Request, res: Response): Promise<void> {
  const body = { ...req.body };
  // Check-in questions are required (WP8 part A): students never get generated ones, so a
  // module saved without them could not be used. Surveys and the lifecycle test have no
  // check-in. A malformed questionnaire is refused here instead of being found by a student.
  const empty = body.checkinQuestions === undefined
    || (Array.isArray(body.checkinQuestions) && body.checkinQuestions.length === 0);
  const moduleId = typeof body.moduleId === 'string' ? body.moduleId : '';
  if (empty && needsCheckin(moduleId, await moduleConfigDb.getConfig(moduleId))) {
    res.status(400).json({ error: 'CHECKIN_REQUIRED', problems: ['Check-in questions are required.'] });
    return;
  }
  if (body.checkinQuestions !== undefined) {
    if (empty) {
      delete body.checkinQuestions;
    } else {
      const problems = validateCheckinQuestions(body.checkinQuestions);
      if (problems.length) {
        res.status(400).json({ error: 'INVALID_CHECKIN_QUESTIONS', problems });
        return;
      }
      body.checkinQuestions = cleanCheckinQuestions(body.checkinQuestions);
    }
  }
  if (!body.recipeId) body.recipeId = crypto.randomUUID();
  const saved = await recipeDb.saveRecipe(body);
  res.json(saved);
}

export async function listVersions(req: Request, res: Response): Promise<void> {
  const versions = await recipeDb.listVersions(req.params.moduleId);
  res.json({ versions });
}

/**
 * POST /recipe/:moduleId/preview-checkin — AUT-08.
 * Generates sample check-in questions from an unsaved recipe (sent in the
 * request body) or falls back to the active version. Does not save anything.
 */
export async function previewCheckin(req: Request, res: Response): Promise<void> {
  const draft  = req.body?.recipe;
  const recipe = draft ?? await recipeDb.getActiveRecipe(req.params.moduleId);
  if (!recipe) { res.status(404).json({ error: 'RECIPE_NOT_FOUND' }); return; }

  const { checkinSystemPrompt } = compileContext(recipe, {});
  const raw = LLM_MODE === 'mock'
    ? mockCheckinQuestions()
    : await callModel(checkinSystemPrompt, [
        { role: 'user', content: 'Generate the check-in questions now.' },
      ], { json: true });

  try {
    const parsed = extractJson<any>(raw);
    const list: any[] = (Array.isArray(parsed) ? parsed : parsed.questions) ?? [];
    const questions = list.map(q => ({ ...q, options: normalizeCheckinOptions(q.options) }));
    res.json({ questions, sample: true });
  } catch {
    res.status(500).json({ error: 'Failed to parse check-in questions from AI response.' });
  }
}
