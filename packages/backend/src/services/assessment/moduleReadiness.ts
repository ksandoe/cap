/**
 * moduleReadiness.ts — whether a module may be offered and started (WP8 part A).
 *
 * Check-in questions are written during authoring, never when a student starts
 * (docs/decisions/2026-12-instructor-activities.md §3). A published module whose
 * active version has no valid fixed check-in questions is *incomplete*: it is not
 * offered on the setup page or the Assignments page, and a launch of it starts
 * nothing. Surveys and the lifecycle test activity have no check-in, so they are
 * always ready.
 */
import { EVENTS, Recipe, CheckinQuestion, TEST_LIFECYCLE_MODULE_ID,
  normalizeCheckinOptions, validateCheckinQuestions } from '@cap/shared';
import { recipeDb } from '../../db/recipeDb';
import { moduleConfigDb, ModuleConfig, recipeIdOf } from '../../db/moduleConfigDb';
import { logger } from '../eventLogger';

/** Thrown by createSession for a module that is not ready; the launch shows "not ready yet". */
export class ActivityNotReady extends Error {
  constructor() { super('ACTIVITY_NOT_READY'); this.name = 'ActivityNotReady'; }
}

/** True when the recipe carries a non-empty check-in questionnaire that passes validation. */
export function hasValidCheckin(recipe: Recipe | null | undefined): boolean {
  const stored = recipe?.checkinQuestions;
  return Array.isArray(stored) && stored.length > 0 && validateCheckinQuestions(stored).length === 0;
}

/**
 * The module's fixed check-in questionnaire, or null when it has none. A stored
 * questionnaire that does not pass validation is not served: it can only get here by
 * a direct database edit, and a student must never see a malformed question.
 */
export function fixedCheckinQuestions(recipe: Recipe | null | undefined): CheckinQuestion[] | null {
  const stored = recipe?.checkinQuestions;
  if (!Array.isArray(stored) || stored.length === 0) return null;
  if (validateCheckinQuestions(stored).length > 0) {
    logger.warn(EVENTS.CHECKIN_QUESTIONS_INVALID, { moduleId: recipe!.moduleId, version: recipe!.version });
    return null;
  }
  return stored.map(q => ({ ...q, options: normalizeCheckinOptions(q.options) }));
}

/** Surveys and the lifecycle test activity have no check-in. */
export function needsCheckin(moduleId: string, cfg: Pick<ModuleConfig, 'activityKind'>): boolean {
  return moduleId !== TEST_LIFECYCLE_MODULE_ID && cfg.activityKind !== 'survey';
}

/** Ready when the module needs no check-in or has a valid one. */
export function checkinReady(moduleId: string, recipe: Recipe | null | undefined,
  cfg: Pick<ModuleConfig, 'activityKind'>): boolean {
  return !needsCheckin(moduleId, cfg) || hasValidCheckin(recipe);
}

/** Reads what it needs and answers checkinReady for one activity, through its module (WP8 part B). */
export async function moduleReady(moduleId: string): Promise<boolean> {
  if (moduleId === TEST_LIFECYCLE_MODULE_ID) return true;
  const cfg = await moduleConfigDb.getConfig(moduleId);
  if (!needsCheckin(moduleId, cfg)) return true;
  return hasValidCheckin(await recipeDb.getActiveRecipe(recipeIdOf(cfg, moduleId)));
}

/** The modules in the list that are ready, in the same order. */
export async function readyModules<T extends { moduleId: string }>(modules: T[]): Promise<T[]> {
  const ready = await Promise.all(modules.map(m => moduleReady(m.moduleId)));
  return modules.filter((_, i) => ready[i]);
}
