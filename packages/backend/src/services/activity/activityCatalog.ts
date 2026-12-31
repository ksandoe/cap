/**
 * activityCatalog.ts — the activities instructors create, and which ones may be chosen
 * (WP8 part B, docs/decisions/2026-12-instructor-activities.md §4).
 *
 * An activity is a row in cap-module-config, keyed by its activity ID. A row with `source`
 * was made on the Activities page (or adopted there from a legacy module); only those are
 * offered on the Canvas setup page and the Assignments page, and only when ready:
 *   - a survey activity whose address passes the allowlist;
 *   - a module activity whose module is published and has valid check-in questions, and,
 *     on the simulator, a simulator assignment that exists, and, when it has checkpoints, an
 *     answer key for every one (services/activity/checkpoints.ts).
 * A retired activity is never offered, but assignments mapped to it keep launching.
 */
import { Recipe, TEST_LIFECYCLE_MODULE_ID, checkpointBlocks } from '@cap/shared';
import { moduleConfigDb, ModuleConfig, recipeIdOf } from '../../db/moduleConfigDb';
import { recipeDb } from '../../db/recipeDb';
import { SAP_MODE } from '../../config/env';
import { surveyAddressProblem } from '../../config/surveyHosts';
import { hasValidCheckin } from '../assessment/moduleReadiness';
import { answerKeyDb, type AnswerKey } from '../../db/answerKeyDb';
import { unansweredCheckpoints } from './checkpoints';
// The engine's registry directly: services/sim/ is student-function code (appSplit.test.ts).
import { getSimActivity } from '@cap/sim-engine';

export type ActivityStatus =
  | 'ready' | 'retired'
  | 'module_missing' | 'module_incomplete' | 'sim_unconfigured' | 'survey_unconfigured' | 'answers_missing';

export interface Activity {
  activityId:     string;
  source:         'module' | 'survey';
  title:          string;
  description:    string;
  /** The module it uses (module activities); the activity ID itself for an adopted legacy row. */
  recipeModuleId?: string;
  moduleTitle?:   string;
  moduleVersion?: number;
  activityKind:   'sim' | 'live' | 'survey';
  /** The survey's host only; the full address stays on the server's row and the edit form. */
  surveyHost?:    string;
  overallMin:     number;
  dimensionFloor: number;
  retired:        boolean;
  status:         ActivityStatus;
  createdAt?:     string;
  createdBy?:     string;
}

/** A published module that is not an activity yet ("Make it an activity"). */
export interface LegacyModule { moduleId: string; moduleTitle: string; activityKind: 'sim' | 'live' | 'survey' }

/** A module an instructor may build an activity from. */
export interface ModuleChoice {
  moduleId: string; moduleTitle: string; moduleDescription: string; version: number;
  complete: boolean; simAvailable: boolean;
}

export const surveyHostOf = (address?: string): string | undefined => {
  try { return address ? new URL(address).hostname : undefined; } catch { return undefined; }
};

const kindOf = (cfg: ModuleConfig): 'sim' | 'live' | 'survey' =>
  cfg.activityKind ?? (SAP_MODE === 'sim' ? 'sim' : 'live');

const simExists = (id?: string) => !!id && !!getSimActivity(id);

export function statusOf(
  cfg: ModuleConfig, recipe: Recipe | null | undefined, answers?: Record<string, AnswerKey>,
): ActivityStatus {
  if (cfg.retired) return 'retired';
  if (cfg.source === 'survey' || cfg.activityKind === 'survey')
    return surveyAddressProblem(cfg.surveyAddress) ? 'survey_unconfigured' : 'ready';
  if (!recipe) return 'module_missing';
  if (!hasValidCheckin(recipe)) return 'module_incomplete';
  if (kindOf(cfg) === 'sim' && !simExists(cfg.simAssignmentId)) return 'sim_unconfigured';
  if (unansweredCheckpoints(recipe, answers).length) return 'answers_missing';
  return 'ready';
}

/** Every activity, and the published modules that are not activities yet. */
export async function loadActivities(): Promise<{ activities: Activity[]; legacy: LegacyModule[] }> {
  const [configs, modules] = await Promise.all([moduleConfigDb.listConfigs(), recipeDb.listActiveModules()]);
  const recipes = new Map<string, Recipe | null>();
  const recipeOf = async (id: string) => {
    if (!recipes.has(id)) recipes.set(id, await recipeDb.getActiveRecipe(id));
    return recipes.get(id) ?? null;
  };

  const activities: Activity[] = [];
  for (const cfg of configs) {
    if (!cfg.source) continue;
    const survey = cfg.source === 'survey';
    const recipe = await recipeOf(recipeIdOf(cfg, cfg.moduleId));
    // Only whether each checkpoint has a key is used here; the keys go no further.
    const answers = !survey && recipe && checkpointBlocks(recipe).length
      ? (await answerKeyDb.get(recipeIdOf(cfg, cfg.moduleId)))?.answers : undefined;
    activities.push({
      activityId:  cfg.moduleId,
      source:      cfg.source,
      title:       cfg.title?.trim() || recipe?.moduleTitle || cfg.moduleId,
      description: cfg.description?.trim() || recipe?.moduleDescription || '',
      ...(survey ? {} : {
        recipeModuleId: recipeIdOf(cfg, cfg.moduleId),
        ...(recipe ? { moduleTitle: recipe.moduleTitle, moduleVersion: recipe.version } : {}),
      }),
      activityKind: survey ? 'survey' : kindOf(cfg),
      ...(survey ? { surveyHost: surveyHostOf(cfg.surveyAddress) } : {}),
      overallMin: cfg.overallMin, dimensionFloor: cfg.dimensionFloor,
      retired: !!cfg.retired,
      status: statusOf(cfg, recipe, answers),
      ...(cfg.createdAt ? { createdAt: cfg.createdAt } : {}),
      ...(cfg.createdBy ? { createdBy: cfg.createdBy } : {}),
    });
  }
  activities.sort((a, b) => a.title.localeCompare(b.title));

  const byId = new Map(configs.map(c => [c.moduleId, c]));
  const legacy = modules
    .filter(m => m.moduleId !== TEST_LIFECYCLE_MODULE_ID && !byId.get(m.moduleId)?.source)
    .map(m => {
      const cfg = byId.get(m.moduleId);
      return { moduleId: m.moduleId, moduleTitle: m.moduleTitle,
        activityKind: cfg ? kindOf(cfg) : (SAP_MODE === 'sim' ? 'sim' : 'live') } as LegacyModule;
    });
  return { activities, legacy };
}

/**
 * What the setup page and the Assignments page offer: ready activities, as
 * { moduleId: activityId, moduleTitle: title } (the shape those pages already use).
 */
export async function offeredActivities(): Promise<{ moduleId: string; moduleTitle: string }[]> {
  const { activities } = await loadActivities();
  return activities.filter(a => a.status === 'ready').map(a => ({ moduleId: a.activityId, moduleTitle: a.title }));
}

/** A display title for every activity ID an assignment may be mapped to, legacy ones included. */
export async function activityTitles(): Promise<Map<string, string>> {
  const [{ activities }, modules] = await Promise.all([loadActivities(), recipeDb.listActiveModules()]);
  const titles = new Map(modules.map(m => [m.moduleId, m.moduleTitle]));
  for (const a of activities) titles.set(a.activityId, a.title);
  return titles;
}

/** The published modules an activity may be built from (not surveys, not the lifecycle test). */
export async function moduleChoices(): Promise<ModuleChoice[]> {
  const modules = await recipeDb.listActiveModules();
  const out: ModuleChoice[] = [];
  for (const m of modules) {
    if (m.moduleId === TEST_LIFECYCLE_MODULE_ID) continue;
    const cfg = await moduleConfigDb.getConfig(m.moduleId);
    if (cfg.source === 'survey' || cfg.activityKind === 'survey' || cfg.recipeModuleId) continue;
    const recipe = await recipeDb.getActiveRecipe(m.moduleId);
    if (!recipe) continue;
    out.push({
      moduleId: m.moduleId, moduleTitle: recipe.moduleTitle, moduleDescription: recipe.moduleDescription ?? '',
      version: recipe.version, complete: hasValidCheckin(recipe), simAvailable: simExists(cfg.simAssignmentId),
    });
  }
  return out.sort((a, b) => a.moduleTitle.localeCompare(b.moduleTitle));
}
