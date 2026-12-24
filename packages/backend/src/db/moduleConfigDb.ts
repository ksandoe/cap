/**
 * moduleConfigDb.ts — Per-activity configuration (WP8 part B,
 * docs/decisions/2026-12-instructor-activities.md §4a).
 *
 * Each row is an **activity**, keyed by its activity ID (the key keeps its historical
 * name, `moduleId`). A row with `source` was made on the Activities page; a row without
 * it is a legacy activity whose ID is its module's ID. Passing thresholds, the kind
 * (simulator, live or survey), the simulator assignment and the survey address are
 * per activity.
 *
 * PK: moduleId (the activity ID)
 * Item: { moduleId, overallMin, dimensionFloor, updatedAt, updatedBy? }
 *
 *   overallMin     — minimum overallScore (0-100) required to pass
 *   dimensionFloor — minimum score on ANY single dimension (a weak
 *                    dimension alone can fail the student)
 *
 * Thresholds are instructor-tunable; the evaluator computes badgeAwarded
 * server-side from them so the model can't improvise pass/fail.
 *
 * When USE_LOCAL_DB=true, delegates to the JSON-file store in
 * localStore.ts so local dev works without AWS.
 */
import { GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { makeDocClient } from './ddbClient';
import { USE_LOCAL_DB } from '../config/env';
import { localModuleConfigDb } from './localStore';

export interface ModuleConfig {
  moduleId:       string;
  overallMin:     number;   // default 60
  dimensionFloor: number;   // default 40
  // Activity kind (work package 1): 'sim' runs the embedded simulator and
  // takes session parameters from the learner's sim instance; 'live' uses
  // the SAP account pool. Defaults from SAP_MODE when unset. 'survey' hands the student to
  // an outside survey (work package 7): no conversation, no SAP account, no simulator.
  activityKind?:   'sim' | 'live' | 'survey';
  // Where a survey activity sends the student (https, host on SURVEY_HOST_ALLOWLIST).
  surveyAddress?:  string;
  // Which simulator assignment this module resolves to (registry key —
  // 'pilot-sales-process' today). Required when activityKind is 'sim'.
  simAssignmentId?: string;
  // ── Activities (WP8 part B) ──
  /** How the activity was made on the Activities page; absent on a legacy row. */
  source?:         'module' | 'survey';
  /** The authored module a 'module' activity uses (its latest published version).
   *  Absent: the activity ID is the module ID (legacy). */
  recipeModuleId?: string;
  /** What students and instructors see; a legacy row falls back to the module's. */
  title?:          string;
  description?:    string;
  /** Hidden from the setup page; assignments already mapped to it keep working. */
  retired?:        boolean;
  createdAt?:      string;
  createdBy?:      string;
  updatedAt?:     string;
  updatedBy?:     string;
}

export const DEFAULT_THRESHOLDS = { overallMin: 60, dimensionFloor: 40 };

/** The module an activity's recipe comes from: its `recipeModuleId`, or (legacy) its own ID. */
export const recipeIdOf = (cfg: Pick<ModuleConfig, 'recipeModuleId'>, activityId: string): string =>
  cfg.recipeModuleId ?? activityId;

/** The module a session's recipe and parameters come from (pinned at session start). */
export const sessionRecipeId = (s: Record<string, any>): string =>
  String(s.recipeModuleId ?? s.moduleId);

const ddb   = makeDocClient();
const TABLE = process.env.DYNAMODB_TABLE_MODULE_CONFIG!;

const ddbModuleConfigDb = {
  async getConfig(moduleId: string): Promise<ModuleConfig> {
    const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { moduleId } }));
    return { moduleId, ...DEFAULT_THRESHOLDS, ...(r.Item ?? {}) } as ModuleConfig;
  },
  async saveConfig(cfg: ModuleConfig): Promise<void> {
    await ddb.send(new PutCommand({ TableName: TABLE, Item: cfg }));
  },
  /** Every stored row (the Activities page). The table is small: one row per activity. */
  async listConfigs(): Promise<ModuleConfig[]> {
    const out: ModuleConfig[] = [];
    let start: Record<string, any> | undefined;
    do {
      const r = await ddb.send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey: start }));
      for (const item of r.Items ?? []) out.push({ ...DEFAULT_THRESHOLDS, ...item } as ModuleConfig);
      start = r.LastEvaluatedKey;
    } while (start);
    return out;
  },
};

export const moduleConfigDb = USE_LOCAL_DB ? localModuleConfigDb : ddbModuleConfigDb;
