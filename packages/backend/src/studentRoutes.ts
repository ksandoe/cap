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
import { serverMode, capModeUnrecognised } from './config/capMode';
import { logger }           from './services/eventLogger';
import { toolJwksHandler }   from './services/lti/toolKey';
import { EVENTS }           from '@cap/shared';
import { authMiddleware }   from './middleware/auth';
import { parseFrameAncestors } from './config/framing';
import { recordExpiryState } from './config/retention';
import { exchangeLaunchCodeRoute } from './services/identity/launchCode';
import { asyncRouter }      from './middleware/asyncRouter';

export function mountStudentRoutes(app: express.Express): void {
  // CAP_MODE=test makes every course a test course (docs/decisions/2026-12-test-mode.md). Say so
  // in the log at every start, so a server is never left in test mode unnoticed.
  if (serverMode() === 'test') {
    logger.warn(EVENTS.CAP_MODE_TEST, {
      message: 'CAP_MODE=test: every course is a test course. Anyone may map assignments, the lifecycle test activity works, and testers can start over. Never use on a server with real courses.',
    });
  } else if (capModeUnrecognised()) {
    logger.warn(EVENTS.CAP_MODE_UNRECOGNISED, { message: 'CAP_MODE is neither "test" nor "production": production rules apply.' });
  }

  // Framing (A8, config/framing.ts). Unset means no policy: say so on a deployed function.
  const frames = parseFrameAncestors(process.env.FRAME_ANCESTORS);
  if (frames.invalid.length) {
    logger.warn(EVENTS.FRAME_ANCESTORS_INVALID, { ignored: frames.invalid.length, message: 'FRAME_ANCESTORS has entries that are not origins (https://host); they are ignored.' });
  }
  if (frames.origins.length === 0 && process.env.AWS_LAMBDA_FUNCTION_NAME) {
    logger.warn(EVENTS.FRAME_ANCESTORS_NOT_SET, { message: 'FRAME_ANCESTORS is not set: any site can frame the student app. Set it to the Canvas origins.' });
  }
  // Student records expire on RECORD_EXPIRES_ON (config/retention.ts). Say so when it can't apply.
  if (process.env.AWS_LAMBDA_FUNCTION_NAME) {
    const expiry = recordExpiryState();
    if (expiry.state === 'unset') {
      logger.warn(EVENTS.RECORD_EXPIRY_NOT_SET, { message: 'RECORD_EXPIRES_ON is not set: student records use rolling timers, and evaluation records never expire.' });
    } else if (expiry.state === 'invalid') {
      logger.warn(EVENTS.RECORD_EXPIRY_INVALID, { message: 'RECORD_EXPIRES_ON is not a date (YYYY-MM-DD): student records use rolling timers.' });
    } else if (expiry.state === 'past') {
      logger.warn(EVENTS.RECORD_EXPIRY_PAST, { date: expiry.date, message: 'RECORD_EXPIRES_ON has passed: new student records use rolling timers. Set the next term\'s date.' });
    }
  }

  // ── Public ────────────────────────────────────────────────────────────────
  app.use('/lti', ltiRouter);
  // A3: the one-time code from a launch address, exchanged once for the session token.
  const launchCodeRouter = asyncRouter();
  launchCodeRouter.post('/exchange', exchangeLaunchCodeRoute);
  app.use('/launch-code', launchCodeRouter);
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
