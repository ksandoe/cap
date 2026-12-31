/**
 * session.ts — Session lifecycle routes
 *
 * GET  /session/status            — Landing-page status for the token's session (always 200)
 * POST /session/start-over        — Test courses only: start this activity again from nothing
 * POST /session/launch-code       — A one-time code that signs a new tab in to this session (A3)
 * GET  /session/:id               — Get current session state
 * POST /session/:id/checkin       — Submit check-in responses
 * POST /session/:id/checkpoint    — Answer a checkpoint question (real-SAP activities)
 * POST /session/:id/verify-sap    — Initiate SAP verification
 * GET  /session/:id/verify-status — Poll SAP verification result
 * POST /session/:id/complete      — Mark session complete (called by assessment service)
 * POST /session/:id/progress      — Persist activity position (step + ticks)
 * POST /session/:id/save          — Student pauses intentionally (SAVED, ~7d)
 * POST /session/:id/retry         — Create retry session (toPhase 2|3)
 *
 * Every /:id route serves only the token's own session (pre-launch review list row 5): an id in
 * the address that is not the token's session is refused before the handler runs.
 */
import { Router } from 'express';
import { asyncRouter } from '../middleware/asyncRouter';
import {
  getSession, submitCheckin, initiateSapVerification,
  getSapVerificationStatus, completeSession, saveSession, createRetry,
  saveProgress, getLandingStatus,
} from '../services/orchestrator/orchestratorService';
import { startOver } from '../services/test/startOverService';
import { submitCheckpoint } from '../services/activity/checkpoints';
import { newLaunchCodeRoute } from '../services/identity/launchCode';
import { logger } from '../services/eventLogger';
import { EVENTS } from '@cap/shared';

export const sessionRouter = asyncRouter();

// Registered before '/:id', or Express reads "status" as a session id.
sessionRouter.get( '/status',            getLandingStatus);
sessionRouter.post('/start-over',        startOver);
sessionRouter.post('/launch-code',       newLaunchCodeRoute);

// Row 5: the session in the address must be the token's own. Ids are random, but a token must
// never reach another student's session by naming it. 403, not 404: the client treats
// SESSION_NOT_FOUND as "the session ended", which this is not.
sessionRouter.param('id', (req, res, next, id) => {
  if (id !== req.session?.sessionId) {
    logger.warn(EVENTS.SESSION_NOT_OWNED, { method: req.method });
    res.status(403).json({ error: { code: 'NOT_YOUR_SESSION', message: 'This session belongs to another launch. Open the activity from Canvas again.' } });
    return;
  }
  next();
});
sessionRouter.get( '/:id',               getSession);
sessionRouter.post('/:id/checkin',       submitCheckin);
sessionRouter.post('/:id/checkpoint',    submitCheckpoint);
sessionRouter.post('/:id/verify-sap',    initiateSapVerification);
sessionRouter.get( '/:id/verify-status', getSapVerificationStatus);
sessionRouter.post('/:id/complete',      completeSession);
sessionRouter.post('/:id/progress',      saveProgress);
sessionRouter.post('/:id/save',          saveSession);
sessionRouter.post('/:id/retry',         createRetry);
