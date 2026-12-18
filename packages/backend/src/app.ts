/**
 * app.ts — Express application entry point.
 *
 * Serves both the Student App and the Admin App from a single backend.
 * Authentication differs by route group:
 *   /lti/*         — public (Canvas-signed JWT, validated by ltiService)
 *   /session/*     — student session JWT (authMiddleware)
 *   /assessment/*  — student session JWT (authMiddleware)
 *   /recipe/*      — student or admin JWT (authMiddleware)
 *   /admin/*       — admin role JWT (authMiddleware + requireRole)
 *
 * In local dev: started directly by tsx watch, listens on PORT (default 3001).
 * In Lambda:    wrapped by serverless-http in lambda/handler.ts.
 */
// config/env must be imported first — it loads .env before other modules read it
import { USE_LOCAL_DB } from './config/env';
import { assertProductionSecrets } from './config/secrets';
import { loadSecretsIntoEnv } from './config/secretsManager';
import { auroraConfigured } from './db/auroraDb';
import express         from 'express';
import fs              from 'fs';
import path            from 'path';
import { ltiRouter }        from './routes/lti';
import { sessionRouter }    from './routes/session';
import { recipeRouter }     from './routes/recipe';
import { assessmentRouter } from './routes/assessment';
import { adminRouter }      from './routes/admin';
import { simRouter }        from './routes/sim';
import { testActivityRouter } from './routes/testActivity';
import { isTestActivityEnabled } from './config/testActivity';
import { logger }           from './services/eventLogger';
import { toolJwksHandler }   from './services/lti/toolKey';
import { EVENTS }           from '@cap/shared';
import { errorHandler }     from './middleware/errorHandler';
import { requestLogger }    from './middleware/requestLogger';
import { authMiddleware }   from './middleware/auth';

// A deployed function refuses to start without its own token and learner-key secrets
// (it never signs tokens with a default written in the source). Local development is exempt.
assertProductionSecrets();

// The lifecycle test activity (docs/lifecycle-test-activity.md) is off unless TEST_ACTIVITY=on.
// Say so in the log at every start while it is on, so it is never left on unnoticed.
if (isTestActivityEnabled()) {
  logger.warn(EVENTS.TEST_ACTIVITY_ENABLED, {
    message: 'TEST_ACTIVITY is on: the lifecycle test activity can be launched and can post test grades. Switch it off when testing is done.',
  });
}

/** The student app's page routes that the server must serve index.html for, so that opening
 *  or refreshing one directly works in a deployed build. Keep in step with the routes in
 *  packages/frontend-student/src/App.tsx (a test checks). */
export const STUDENT_PAGES = ['launch', 'landing', 'wizard', 'error', 'exit', 'test-activity'] as const;

export const app = express();

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(requestLogger);

// CORS — deployed frontends call the API cross-origin. Lock down with
// ALLOWED_ORIGINS (comma-separated); default allows any origin (demo only).
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.length === 0 || (origin && ALLOWED_ORIGINS.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGINS.length ? origin! : '*');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  next();
});

// ── Public ────────────────────────────────────────────────────────────────────
app.use('/lti', ltiRouter);
// The tool's PUBLIC key, for Canvas's developer key (Public JWK URL). Public data only.
app.get('/.well-known/jwks.json', toolJwksHandler);
app.get('/health', (_req, res) => res.json({ ok: true, ts: new Date().toISOString() }));

// Recipe image assets — public read (screenshots, no student data).
// NOTE: mounted at /img, NOT /assets — Vite emits the SPA bundles under
// /assets/ and shadowing that path 404s the frontend bundles.
app.get('/img/:id', async (req, res, next) => {
  try {
    const { assetDb } = require('./db/assetDb');
    const a = await assetDb.get(req.params.id);
    if (!a) { res.status(404).end(); return; }
    res.setHeader('Content-Type', a.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(Buffer.from(a.data, 'base64'));
  } catch (err) { next(err); }
});

// ── Dev/demo routes (Canvas launchpad; never enable in real production) ──────
if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_DEV_ROUTES === 'true') {
  if (USE_LOCAL_DB || !auroraConfigured()) {
    require('./db/localStore').seedLocalStore();
    console.log('[dev] JSON-file store active (local dev or demo without Aurora)');
  }
  app.use('/dev', require('./routes/dev').devRouter);
}

// ── Student App routes (session JWT required) ─────────────────────────────────
app.use('/session',    authMiddleware, sessionRouter);
app.use('/assessment', authMiddleware, assessmentRouter);
app.use('/recipe',     authMiddleware, recipeRouter);
app.use('/sim',        authMiddleware, simRouter);
app.use('/test-activity', authMiddleware, testActivityRouter);

// ── Admin App routes (login is public; authMiddleware applied inside router) ──
app.use('/admin',      adminRouter);

// ── Static SPA hosting ────────────────────────────────────────────────────────
// In the deployed demo both frontends are bundled alongside the Lambda code
// (public/student, public/admin) and served from the same origin:
//   Student App → /           Admin App → /admin-app/
// In local dev these directories don't exist — Vite serves the apps instead.
const publicDir   = path.join(__dirname, 'public');
const studentDist = path.join(publicDir, 'student');
const adminDist   = path.join(publicDir, 'admin');
if (fs.existsSync(studentDist)) {
  app.use('/admin-app', express.static(adminDist));
  app.get(/^\/admin-app(\/.*)?$/, (_req, res) =>
    res.sendFile(path.join(adminDist, 'index.html')));
  app.use(express.static(studentDist));
  // Every page route of the student app must be in STUDENT_PAGES, or opening it directly
  // (or refreshing it) is a 404 in a deployed build, though it works in local dev. A test
  // reads the routes in the student app's App.tsx and fails if one is missing here.
  app.get(new RegExp(`^/(${STUDENT_PAGES.join('|')})?$`), (_req, res) =>
    res.sendFile(path.join(studentDist, 'index.html')));
}

app.use(errorHandler);

// Local dev server
if (process.env.NODE_ENV !== 'production') {
  const port = process.env.PORT ?? 3001;
  // A developer can name secrets in APP_SECRETS_ID and run with their own AWS sign-in (for
  // example the small secret holding only the Canvas key, infra/secrets.md): they are loaded
  // before serving. Unset, this does nothing. In Lambda the handler has already loaded them.
  const ready = process.env.AWS_LAMBDA_FUNCTION_NAME
    ? Promise.resolve()
    : loadSecretsIntoEnv().then(() => undefined);
  ready
    .then(() => app.listen(port, () => console.log(`Backend running → http://localhost:${port}`)))
    .catch(err => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
}
