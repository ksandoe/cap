/**
 * appBuilder.ts — builds the Express application for one kind of function.
 *
 *   'student'  the Canvas launch, the student API and the student app. Lambda: handler.ts
 *   'admin'    /admin/* and the admin app. Lambda: adminHandler.ts
 *   'all'      both together, for local development and the tests ONLY. It refuses to start
 *              inside a Lambda, so a combined function cannot be deployed by accident.
 *
 * What each kind mounts lives in its own module (studentRoutes.ts, adminRoutes.ts) and is passed
 * in, so the student bundle does not contain the admin code and the admin bundle does not
 * contain the launch or student code. A test (appSplit.test.ts) checks what each one answers.
 *
 * Authentication differs by route group:
 *   /lti/*         — public (Canvas-signed JWT, validated by ltiService)
 *   /session/*     — student session JWT (authMiddleware)
 *   /assessment/*  — student session JWT (authMiddleware)
 *   /recipe/:id    — student session JWT (authMiddleware)
 *   /admin/*       — admin JWT, a different secret and audience (adminAuthMiddleware + requireRole)
 */
// config/env must be imported first — it loads .env before other modules read it
import './config/env';
import { assertProductionSecrets, type AppKind } from './config/secrets';
import express         from 'express';
import fs              from 'fs';
import path            from 'path';
import { errorHandler }     from './middleware/errorHandler';
import { requestLogger }    from './middleware/requestLogger';
import { framingHeaders }   from './config/framing';

export type { AppKind };

/** The student app's page routes that the server must serve index.html for, so that opening
 *  or refreshing one directly works in a deployed build. Keep in step with the routes in
 *  packages/frontend-student/src/App.tsx (a test checks). */
export const STUDENT_PAGES = ['launch', 'landing', 'wizard', 'error', 'exit', 'test-activity', 'survey-start'] as const;

/** The routes of one side, added to the app after the shared middleware. */
export type MountRoutes = (app: express.Express) => void;

export function buildApp(kind: AppKind, parts: { student?: MountRoutes; admin?: MountRoutes }): express.Express {
  if (kind === 'all' && process.env.AWS_LAMBDA_FUNCTION_NAME) {
    throw new Error('The combined app is for local development and tests only. Deploy the student function (lambda/handler.ts) and the admin function (lambda/adminHandler.ts) separately.');
  }
  const serveStudent = kind === 'student' || kind === 'all';
  const serveAdmin   = kind === 'admin'   || kind === 'all';
  if (serveStudent !== !!parts.student || serveAdmin !== !!parts.admin) {
    throw new Error(`buildApp('${kind}') was given the wrong routes.`);
  }

  // A deployed function refuses to start without its own token secrets (it never signs tokens
  // with a default written in the source). Local development is exempt.
  assertProductionSecrets(process.env, kind);

  const app = express();

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(requestLogger);

  // Who may frame this function's pages (A8, config/framing.ts): Canvas for the student function,
  // nobody for the admin function. On every response, the launch and setup pages included.
  const framing = framingHeaders(kind);
  if (Object.keys(framing).length) {
    app.use((_req, res, next) => {
      for (const [k, v] of Object.entries(framing)) res.setHeader(k, v);
      next();
    });
  }

  // CORS — with one origin per function the apps call their own function, so CORS is only needed
  // for local development and for a deliberate cross-origin setup. Lock down with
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

  app.get('/health', (_req, res) => res.json({ ok: true, ts: new Date().toISOString() }));

  // Recipe image assets — public read (screenshots, no student data). Both functions serve
  // them: the student wizard shows them and the admin authoring pages preview them.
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

  // ── The routes of each side ─────────────────────────────────────────────────
  parts.student?.(app);
  parts.admin?.(app);

  // ── Static SPA hosting ──────────────────────────────────────────────────────
  // The deployed zips carry only their own app beside the code: public/student for the student
  // function, public/admin for the admin function. In local dev these directories don't exist —
  // Vite serves the apps instead.
  const publicDir   = path.join(__dirname, 'public');
  const studentDist = path.join(publicDir, 'student');
  const adminDist   = path.join(publicDir, 'admin');
  if (serveAdmin && fs.existsSync(adminDist)) {
    app.use('/admin-app', express.static(adminDist));
    app.get(/^\/admin-app(\/.*)?$/, (_req, res) =>
      res.sendFile(path.join(adminDist, 'index.html')));
    // The admin function's own address has nothing at its root: send people to the app.
    if (kind === 'admin') app.get('/', (_req, res) => res.redirect('/admin-app/'));
  }
  if (serveStudent && fs.existsSync(studentDist)) {
    app.use(express.static(studentDist));
    // Every page route of the student app must be in STUDENT_PAGES, or opening it directly
    // (or refreshing it) is a 404 in a deployed build, though it works in local dev. A test
    // reads the routes in the student app's App.tsx and fails if one is missing here.
    app.get(new RegExp(`^/(${STUDENT_PAGES.join('|')})?$`), (_req, res) =>
      res.sendFile(path.join(studentDist, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
