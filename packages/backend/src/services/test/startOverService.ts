/**
 * startOverService.ts — POST /session/start-over: a tester starts an activity again from nothing
 * (docs/decisions/2026-12-test-mode.md). Test courses only.
 *
 * For the token's learner and activity it removes CAP's sessions (releasing any SAP pool
 * account), the completion record (a survey's too, which production never allows), and the
 * simulator's documents. Canvas's gradebook is not touched: the old grade stays until a new one
 * is posted. Survey tickets already issued stay valid until they expire, so an old survey tab
 * could record a new completion; that is acceptable in a test course.
 *
 * The test-course check uses the signed token, set at launch, so it holds even after the
 * session itself is gone.
 */
import { Request, Response } from 'express';
import { EVENTS } from '@cap/shared';
import { sessionDb } from '../../db/sessionDb';
import { releaseSapAccount } from '../sap/sapPool';
import { deleteCompletion, recordRef } from '../grade/completionService';
import { resolveActivity } from '../sim/simService';
import { simStore } from '../../db/simDb';
import { logger } from '../eventLogger';

const MAX_SESSIONS = 20;

export async function startOver(req: Request, res: Response): Promise<void> {
  const token = req.session!;
  if (token.testMode !== true) {
    res.status(403).json({ error: { code: 'NOT_TEST_COURSE', message: 'Start over is available in test courses only.' } });
    return;
  }
  const learnerKey = token.canvasUuid;
  if (!learnerKey) {
    res.status(409).json({ error: { code: 'NO_LEARNER', message: 'This launch has no learner to start over.' } });
    return;
  }
  const moduleId = token.moduleId;

  // The token's own session, then any other live one for this learner and activity.
  let removed = 0;
  const drop = async (s: any) => {
    if (s.sapUsername) await releaseSapAccount(s.sapUsername);
    await sessionDb.deleteSession(s.sessionId);
    removed++;
  };
  const own: any = await sessionDb.getSession(token.sessionId);
  if (own && own.canvasUuid === learnerKey && own.moduleId === moduleId) await drop(own);
  for (let i = 0; i < MAX_SESSIONS; i++) {
    const s: any = await sessionDb.findActiveSession(learnerKey, moduleId);
    if (!s) break;
    await drop(s);
  }

  await deleteCompletion(learnerKey, moduleId, { startOver: true });

  let simCleared = false;
  const { kind } = await resolveActivity(moduleId);
  if (kind === 'sim') { await simStore.purge({ learnerKey, activityId: moduleId }); simCleared = true; }

  logger.info(EVENTS.TEST_START_OVER, { recordRef: recordRef(learnerKey, moduleId), sessions: removed, simCleared });
  res.json({ ok: true });
}
