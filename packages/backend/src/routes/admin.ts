/**
 * admin.ts — Admin App backend routes.
 *
 * Every route except sign-in requires a valid admin token for an ACTIVE account. The person's
 * roles (admin | instructor | researcher | author, any combination) are read from their account on
 * each request, and each route lists the roles that may use it. No role implies another: admin
 * runs the platform and does not, by itself, read student or research data or author content.
 * The route-to-roles table is pinned by tests/adminRoles.test.ts.
 *
 * GET  /admin/auth/config          → how this app signs in (public)
 * POST /admin/auth/cognito         → exchange a Cognito ID token for a CAP token (public)
 * POST /admin/auth/dev             → local development sign-in (public; 404 when deployed)
 * GET  /admin/me                   → who am I and my roles (any signed-in account)
 * GET|POST|PUT /admin/accounts     → manage accounts (admin)
 *
 * GET  /admin/sessions             → list sessions for a module (instructor)
 * GET  /admin/sessions/:id/transcript → get transcript (instructor)
 * GET  /admin/sessions/export      → CSV export (instructor)
 * POST /admin/sessions/:id/grant-retry → grant extra retry (instructor)
 * POST /admin/sessions/:id/review  → submit evaluation review (instructor)
 *
 * POST /admin/research/query       → query research schema (researcher)
 * POST /admin/research/export      → export dataset (researcher)
 * GET  /admin/research/consent     → consent config (researcher)
 *
 * GET  /admin/module-config/:id    → get module config (instructor)
 * POST /admin/module-config        → save module config (instructor)
 * GET  /admin/sap-pool/status      → pool status (admin)
 * POST /admin/sap-pool/import      → bulk import accounts (admin)
 * POST /admin/sap-pool/:u/release  → force-release account (admin)
 * POST /admin/audit-log/query      → query audit log (admin)
 * GET  /admin/health               → integration health (admin)
 * GET  /admin/irb-config/:id       → IRB config (admin)
 * POST /admin/irb-config           → save IRB config (admin)
 *
 * /admin/activities[/:id[/retire|/adopt]] → the Activities page (instructor, WP8 part B)
 * /admin/authoring/*               → v3 guided authoring (author):
 *   drafts CRUD, :id/publish, extract-text (file→text), generate (AI draft)
 */
import { Router } from 'express';
import { asyncRouter } from '../middleware/asyncRouter';
import { requireRole }    from '../middleware/requireRole';
import { adminAuthMiddleware } from '../middleware/adminAuth';
import { recipeAuthoringRouter } from './recipe';
import * as instructor from '../services/admin/instructorService';
import * as researcher  from '../services/admin/researcherService';
import * as adminSvc    from '../services/admin/adminService';
import * as authoring   from '../services/admin/authoringService';
import * as platform    from '../services/admin/platformService';
import { handleAuthConfig, handleCognitoSignIn, handleDevSignIn, handleMe } from '../services/admin/authService';
import * as accounts from '../services/admin/accountService';
import * as bindings from '../services/admin/bindingService';
import * as surveys from '../services/admin/surveyAdminService';
import * as activities from '../services/admin/activityAdminService';

export const adminRouter = asyncRouter();

// ── Auth (public within admin routes) ────────────────────────────────────────
adminRouter.get( '/auth/config',  handleAuthConfig);
adminRouter.post('/auth/cognito', handleCognitoSignIn);
adminRouter.post('/auth/dev',     handleDevSignIn);        // local development only: 404 anywhere else

// Everything below requires a valid admin JWT
adminRouter.use(adminAuthMiddleware);

// Who am I: any signed-in, active account
adminRouter.get('/me', handleMe);

// Recipe authoring (it used to be /recipe, shared with the student wizard's read of a recipe)
adminRouter.use('/recipe', recipeAuthoringRouter);

// ── Instructor routes ─────────────────────────────────────────────────────────
adminRouter.get( '/sessions',                    requireRole(['instructor']), instructor.listSessions);
adminRouter.get( '/sessions/export',             requireRole(['instructor']), instructor.exportCsv);
adminRouter.get( '/sessions/:id/transcript',     requireRole(['instructor']), instructor.getTranscript);
adminRouter.post('/sessions/:id/grant-retry',    requireRole(['instructor']), instructor.grantRetry);
adminRouter.post('/sessions/:id/review',         requireRole(['instructor']), instructor.reviewEvaluation);

// De-identified evaluation records (rubric scores + transcripts) — the
// same dataset researchers see post-IRB. No student identifiers exist
// in this store.
adminRouter.get( '/evaluations',                 requireRole(['instructor','researcher']), instructor.listEvaluations);
adminRouter.get( '/evaluations/:id',             requireRole(['instructor','researcher']), instructor.getEvaluation);

// ── Researcher routes ─────────────────────────────────────────────────────────
adminRouter.post('/research/query',              requireRole(['researcher']), researcher.queryResearch);
adminRouter.post('/research/export',             requireRole(['researcher']), researcher.exportResearch);
adminRouter.get( '/research/consent',            requireRole(['researcher']), researcher.getConsentConfig);

// Recipe image uploads — any content role can embed screenshots (admin, being platform-only, cannot)
adminRouter.post('/images',                       requireRole(['author','instructor','researcher']), adminSvc.uploadImage);

// ── Guided authoring (v3): drafts + AI generation ─────────────────────────────
adminRouter.get(   '/authoring/drafts',            requireRole(['author']), authoring.listDrafts);
adminRouter.post(  '/authoring/drafts',            requireRole(['author']), authoring.createDraft);
adminRouter.get(   '/authoring/drafts/:id',        requireRole(['author']), authoring.getDraft);
adminRouter.put(   '/authoring/drafts/:id',        requireRole(['author']), authoring.updateDraft);
adminRouter.delete('/authoring/drafts/:id',        requireRole(['author']), authoring.deleteDraft);
adminRouter.post(  '/authoring/drafts/:id/publish',requireRole(['author']), authoring.publishDraft);
adminRouter.post(  '/authoring/extract-text',      requireRole(['author']), authoring.extractText);
adminRouter.post(  '/authoring/generate',          requireRole(['author']), authoring.generate);

// ── Admin routes (platform operations) ────────────────────────────────────────
// Module config (passing thresholds): instructors
adminRouter.get( '/module-config/:id',           requireRole(['instructor']), adminSvc.getModuleConfig);
adminRouter.post('/module-config',               requireRole(['instructor']), adminSvc.saveModuleConfig);

// Which activity each Canvas placement opens (A7)
adminRouter.get( '/bindings',                    requireRole(['instructor']), bindings.listBindingsHandler);
adminRouter.post('/bindings',                    requireRole(['instructor']), bindings.bindHandler);
adminRouter.post('/bindings/unbind',             requireRole(['instructor']), bindings.unbindHandler);
// Test courses (docs/decisions/2026-12-test-mode.md): loosens the rules for a course, so admins only
adminRouter.post('/test-courses',                requireRole(['admin']), bindings.setTestCourseHandler);
// Activities (WP8 part B): instructors create them from authored modules or Qualtrics surveys
adminRouter.get( '/activities',                  requireRole(['instructor']), activities.listActivitiesHandler);
adminRouter.post('/activities',                  requireRole(['instructor']), activities.createActivityHandler);
adminRouter.get( '/activities/:id',              requireRole(['instructor']), activities.getActivityHandler);
adminRouter.put( '/activities/:id',              requireRole(['instructor']), activities.updateActivityHandler);
adminRouter.post('/activities/:id/retire',       requireRole(['instructor']), activities.retireActivityHandler);
adminRouter.post('/activities/:id/adopt',        requireRole(['instructor']), activities.adoptActivityHandler);
// Survey activities (WP7 S2): superseded by /activities (WP8); kept for one release
adminRouter.get( '/surveys',                     requireRole(['author']), surveys.listSurveys);
adminRouter.post('/surveys',                     requireRole(['author']), surveys.saveSurvey);
// Platform settings — master rubric override.
adminRouter.get(   '/platform',                  requireRole(['admin']), platform.getPlatform);
adminRouter.put(   '/platform/rubric',           requireRole(['admin']), platform.saveRubric);
adminRouter.delete('/platform/rubric',           requireRole(['admin']), platform.resetRubric);

// Accounts: who may sign in, and with which roles. 
adminRouter.get( '/accounts',                    requireRole(['admin']), accounts.listAccountsHandler);
adminRouter.post('/accounts',                    requireRole(['admin']), accounts.createAccountHandler);
adminRouter.put( '/accounts/:email',             requireRole(['admin']), accounts.updateAccountHandler);

adminRouter.get( '/sap-pool/status',             requireRole(['admin']), adminSvc.getSapPoolStatus);
adminRouter.post('/sap-pool/import',             requireRole(['admin']), adminSvc.importSapAccounts);
adminRouter.post('/sap-pool/:username/release',  requireRole(['admin']), adminSvc.releaseSapAccount);
adminRouter.post('/audit-log/query',             requireRole(['admin']), adminSvc.queryAuditLog);
adminRouter.get( '/health',                      requireRole(['admin']), adminSvc.getIntegrationHealth);
adminRouter.get( '/irb-config/:id',              requireRole(['admin']), adminSvc.getIrbConfig);
adminRouter.post('/irb-config',                  requireRole(['admin']), adminSvc.saveIrbConfig);

// Grade return (B3): which completions still owe Canvas a score, and a manual
// retry of all of them. Admin-only — the records hold per-learner posting data.
adminRouter.get( '/grades/pending',              requireRole(['admin']), adminSvc.listPendingGradesHandler);
adminRouter.post('/grades/retry-pending',        requireRole(['admin']), adminSvc.retryPendingGradesHandler);
