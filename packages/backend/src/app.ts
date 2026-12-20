/**
 * app.ts — the COMBINED app (student and admin together), for local development and the tests.
 *
 * Deployed, the two halves run as separate functions: studentApp.ts (lambda/handler.ts) and
 * adminApp.ts (lambda/adminHandler.ts). See docs/decisions/2026-12-admin-split.md. The combined
 * app refuses to start inside a Lambda.
 *
 * In local dev: started directly by tsx watch, listens on PORT (default 3001).
 */
import { loadSecretsIntoEnv } from './config/secretsManager';
import { buildApp, STUDENT_PAGES } from './appBuilder';
import { mountStudentRoutes } from './studentRoutes';
import { mountAdminRoutes } from './adminRoutes';

export { STUDENT_PAGES };
export const app = buildApp('all', { student: mountStudentRoutes, admin: mountAdminRoutes });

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
