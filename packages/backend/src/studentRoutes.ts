/**
 * studentRoutes.ts — what the STUDENT function mounts: the Canvas launch, the key address, the
 * student API (student session JWT) and the dev launchpad when enabled. No admin route.
 */
import type express from 'express';
import { USE_LOCAL_DB } from './config/env';
import { auroraConfigured } from './db/auroraDb';
import { ltiRouter }        from './routes/lti';
import { sessionRouter }    from './routes/session';
import { recipeRouter }     from './routes/recipe';
import { assessmentRouter } from './routes/assessment';
import { simRouter }        from './routes/sim';
import { testActivityRouter } from './routes/testActivity';
import { surveyRouter }     from './routes/survey';
import { isTestActivityEnabled } from './config/testActivity';
import { logger }           from './services/eventLogger';
import { toolJwksHandler }   from './services/lti/toolKey';
import { EVENTS }           from '@cap/shared';
import { authMiddleware }   from './middleware/auth';

export function mountStudentRoutes(app: express.Express): void {
  // The lifecycle test activity (docs/lifecycle-test-activity.md) is off unless TEST_ACTIVITY=on.
  // Say so in the log at every start while it is on, so it is never left on unnoticed.
  if (isTestActivityEnabled()) {
    logger.warn(EVENTS.TEST_ACTIVITY_ENABLED, {
      message: 'TEST_ACTIVITY is on: the lifecycle test activity can be launched and can post test grades. Switch it off when testing is done.',
    });
  }

  // ── Public ────────────────────────────────────────────────────────────────
  app.use('/lti', ltiRouter);
  // The tool's PUBLIC key, for Canvas's developer key (Public JWK URL). Public data only.
  app.get('/.well-known/jwks.json', toolJwksHandler);

  // ── Dev/demo routes (Canvas launchpad; never enable in real production) ───
  // They issue student sessions, so only the student side has them.
  if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_DEV_ROUTES === 'true') {
    if (USE_LOCAL_DB || !auroraConfigured()) {
      require('./db/localStore').seedLocalStore();
      console.log('[dev] JSON-file store active (local dev or demo without Aurora)');
    }
    app.use('/dev', require('./routes/dev').devRouter);
  }

  // ── Student App routes (student session JWT required) ─────────────────────
  app.use('/session',    authMiddleware, sessionRouter);
  app.use('/assessment', authMiddleware, assessmentRouter);
  app.use('/recipe',     authMiddleware, recipeRouter);
  app.use('/sim',        authMiddleware, simRouter);
  app.use('/test-activity', authMiddleware, testActivityRouter);
  // The consent survey: /start takes the student token; resolve and complete take Qualtrics'
  // shared secret; /done is a plain page (routes/survey.ts).
  app.use('/survey', surveyRouter);
}
