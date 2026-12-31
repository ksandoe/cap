/**
 * checkpoints.ts — questions a student answers from what the SAP WebGUI shows
 * (docs/decisions/2027-01-sap-webgui-activities.md).
 *
 * Until SAP can be queried (an API from UCC), a real-SAP activity checks the student's work
 * by asking for a value SAP shows: the net value of the sales order they made, say, or, in
 * the Navigation scavenger hunt, something they found on a screen. The question is a
 * `checkpoint` block in the recipe; the right answer is in cap-answer-keys (db/answerKeyDb.ts),
 * which the browser and the AI conversation never see. The student's progress is
 * session.checkpoints: { [blockId]: { correct, attempts, correctAt? } }, never the answer typed.
 *
 * POST /session/:id/checkpoint { blockId, answer } → { correct, attempts }
 * runSapVerification passes a checkpoint activity once every checkpoint is correct.
 */
import { Request, Response } from 'express';
import {
  EVENTS, checkpointBlocks,
  type CheckpointBlock, type CheckpointState, type Recipe,
} from '@cap/shared';
import { answerKeyDb, type AnswerKey } from '../../db/answerKeyDb';
import { sessionDb } from '../../db/sessionDb';
import { recipeDb } from '../../db/recipeDb';
import { sessionRecipeId } from '../../db/moduleConfigDb';
import { logger } from '../eventLogger';

/** Longest answer accepted. Values from SAP screens are short; this keeps junk out of the comparison. */
export const MAX_ANSWER_LENGTH = 200;
const DEFAULT_TOLERANCE = 0.01;
const ENDED = new Set(['COMPLETED', 'EXPIRED', 'INTERRUPTED']);

/**
 * The numbers an answer could mean, as a student might type it from an SAP screen: "1,234.56",
 * "1.234,56", "$ 1234.5", "1 234,56 USD". The last separator is the decimal point when both appear,
 * and a repeated one groups thousands. A single separator followed by exactly three digits is
 * ambiguous ("1,234" is 1234 in the US and 1.234 in much of Europe; SAP shows quantities either
 * way), so both readings are returned; any other single separator is the decimal point.
 * Empty if there is no number.
 */
export function parseNumbers(raw: string): number[] {
  let s = raw.replace(/[^\d.,-]/g, '');
  const sign = s.startsWith('-') ? -1 : 1;
  s = s.replace(/-/g, '');
  if (!/\d/.test(s)) return [];
  const readings: string[] = [];
  const dot = s.lastIndexOf('.'), comma = s.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) {
    const decimal = dot > comma ? '.' : ',';
    const group   = decimal === '.' ? ',' : '.';
    readings.push(s.split(group).join('').replace(decimal, '.'));
  } else if (dot >= 0 || comma >= 0) {
    const parts = s.split(dot >= 0 ? '.' : ',');
    if (parts.length > 2) readings.push(parts.join(''));
    else if (parts[1].length === 3) readings.push(parts.join(''), parts.join('.'));
    else readings.push(parts.join('.'));
  } else {
    readings.push(s);
  }
  return readings
    .filter(r => /^(\d+\.?\d*|\.\d+)$/.test(r))
    .map(r => sign * Number(r))
    .filter(Number.isFinite);
}

/** Text compared without case or extra spaces; digits-only values also ignore leading zeros. */
export function normalizeText(raw: string): string {
  const t = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  return /^\d+$/.test(t) ? t.replace(/^0+(?=\d)/, '') : t;
}

/** Whether the answer typed matches the key. A key of the wrong type for the block never matches. */
export function answerMatches(key: AnswerKey, block: CheckpointBlock, answer: string): boolean {
  if (key.type !== block.answerType) return false;
  switch (key.type) {
    case 'number': {
      const tolerance = (key.tolerance ?? DEFAULT_TOLERANCE) + 1e-9;
      return parseNumbers(answer).some(n => Math.abs(n - key.value) <= tolerance);
    }
    case 'text':
      return key.accept.some(a => normalizeText(a) === normalizeText(answer));
    case 'choice':
      return answer === key.optionId && !!block.options?.some(o => o.optionId === answer);
  }
}

/** The checkpoints in a recipe that have no usable answer key (missing, or the wrong type). */
export function unansweredCheckpoints(recipe: Recipe | null | undefined, answers: Record<string, AnswerKey> | undefined): string[] {
  return checkpointBlocks(recipe)
    .filter(b => answers?.[b.blockId]?.type !== b.answerType)
    .map(b => b.blockId);
}

/** The verification result for a checkpoint activity: passed when every checkpoint is correct. */
export function checkpointVerification(recipe: Recipe | null | undefined, progress: Record<string, CheckpointState> | undefined) {
  const items = checkpointBlocks(recipe)
    .filter(b => !progress?.[b.blockId]?.correct)
    .map(b => ({
      key: b.blockId, status: 'missing' as const,
      studentMessage: `Answer "${b.title?.trim() || b.prompt}" correctly before you finish.`,
    }));
  return { passed: items.length === 0, items };
}

/** POST /session/:id/checkpoint — the session's ownership is checked by routes/session.ts. */
export async function submitCheckpoint(req: Request, res: Response): Promise<void> {
  const session = await sessionDb.getSession(req.params.id) as any;
  if (!session) { res.status(404).json({ error: 'SESSION_NOT_FOUND' }); return; }
  if (ENDED.has(session.state)) {
    res.status(409).json({ error: { code: 'SESSION_ENDED', message: 'This activity has ended.' } });
    return;
  }

  const { blockId, answer } = req.body ?? {};
  if (typeof blockId !== 'string' || typeof answer !== 'string' || !answer.trim() || answer.length > MAX_ANSWER_LENGTH) {
    res.status(400).json({ error: { code: 'BAD_ANSWER', message: 'Enter an answer first.' } });
    return;
  }

  const moduleId = sessionRecipeId(session);
  const recipe = await recipeDb.getActiveRecipe(moduleId);
  const block = checkpointBlocks(recipe).find(b => b.blockId === blockId);
  if (!block) {
    res.status(404).json({ error: { code: 'CHECKPOINT_NOT_FOUND', message: 'This question is no longer part of the activity. Reload the page.' } });
    return;
  }

  const progress: Record<string, CheckpointState> = session.checkpoints ?? {};
  const prior = progress[blockId];
  // Once right, always right: a later wrong answer never takes it away.
  if (prior?.correct) { res.json({ correct: true, attempts: prior.attempts }); return; }

  const key = (await answerKeyDb.get(moduleId))?.answers?.[blockId];
  if (!key || key.type !== block.answerType) {
    logger.warn(EVENTS.CHECKPOINT_NOT_CONFIGURED, { sessionId: session.sessionId, moduleId, blockId });
    res.status(503).json({ error: { code: 'CHECKPOINT_NOT_CONFIGURED', message: "This question isn't set up yet. Tell your instructor." } });
    return;
  }

  const correct  = answerMatches(key, block, answer);
  const attempts = (prior?.attempts ?? 0) + 1;
  const at = new Date().toISOString();
  const state: CheckpointState = { correct, attempts, ...(correct ? { correctAt: at } : {}) };
  await sessionDb.updateSession(session.sessionId, {
    checkpoints: { ...progress, [blockId]: state }, lastActivityAt: at,
  });
  // The answer typed is never logged: a right one is the answer key.
  logger.info(EVENTS.CHECKPOINT_ANSWERED, { sessionId: session.sessionId, moduleId, blockId, correct, attempt: attempts });
  res.json({ correct, attempts });
}
