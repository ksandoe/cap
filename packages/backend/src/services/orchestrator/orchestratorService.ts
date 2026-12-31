/**
 * orchestratorService.ts
 *
 * Central workflow coordinator. Owns:
 *   - Session creation from LTI context
 *   - Phase gate enforcement
 *   - SAP verification initiation and polling
 *   - Save / resume lifecycle (SAVED state)
 *   - Stale-session sweep (INTERRUPTED — releases held SAP accounts)
 *   - Post-completion workflow (grade + badge + account release)
 *   - Retry session creation
 *
 * Session states per the lifecycle table:
 *   in-progress (LAUNCHED/LEARNING/SAP_PENDING/SAP_VERIFIED/CHECKOUT)
 *     — student actively working; SAP account held; swept after 24h idle
 *   SAVED       — student paused intentionally; account held ~7 days
 *   INTERRUPTED — idle timeout; SAP account reset (stub) + released
 *   COMPLETED   — verified + done; evidence captured, account released
 *
 * All session state lives in DynamoDB (cap-sessions) with a TTL
 * equal to the session expiry. On completion the record is destroyed
 * immediately after grade return and badge issuance succeed.
 */
import { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { generateTempUserId } from '../identity/tempUser';
import { issueSessionToken }  from '../identity/sessionToken';
import { acquireSapAccount, releaseSapAccount } from '../sap/sapPool';
import { verifySapDocuments } from '../sap/sapConnector';
import { postGradeToCanvas }  from '../grade/gradeService';
import {
  noteLaunch, recordCompletion, recordGradeOutcome,
} from '../grade/completionService';
import { issueBadge }         from '../badge/badgeService';
import { sessionDb }          from '../../db/sessionDb';
import { recipeDb }           from '../../db/recipeDb';
import { paramDb }            from '../../db/paramDb';
import { moduleConfigDb, DEFAULT_THRESHOLDS, recipeIdOf, sessionRecipeId } from '../../db/moduleConfigDb';
import { evalDb }             from '../../db/evalDb';
import { recordExpiry }       from '../../config/retention';
import { logger }             from '../eventLogger';
import {
  getOrCreateSimInstance, resolveActivity, toRecipeParameters, verifySimActivity,
} from '../sim/simService';
import { EVENTS, PHASES, TEST_LIFECYCLE_MODULE_ID, checkpointBlocks, usesWebgui, type GradeFailure } from '@cap/shared';
import { checkpointVerification } from '../activity/checkpoints';
import { webguiUrl } from '../../config/webgui';
import { completionDb }       from '../../db/completionDb';
import { describeGradeFailure } from '../grade/gradeDiagnostics';
import { serverMode } from '../../config/capMode';
import { moduleReady, ActivityNotReady } from '../assessment/moduleReadiness';

const SESSION_TTL_HOURS   = parseInt(process.env.SESSION_TTL_HOURS ?? '8', 10);
const SAVED_TTL_DAYS      = parseInt(process.env.SAVED_TTL_DAYS ?? '7', 10);
const INTERRUPT_AFTER_HRS = 24;

const now = () => new Date().toISOString();
const ttlIn = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

/** In-progress states — an idle session in one of these holds a SAP account. */
const IN_PROGRESS = new Set(['LAUNCHED', 'LEARNING', 'SAP_PENDING', 'SAP_VERIFIED', 'CHECKIN', 'CHECKOUT', 'EVALUATING']);

/** The in-progress state to resume into, derived from how far the student got. */
function stateForPhase(phase: number): string {
  if (phase >= PHASES.CHECKOUT) return 'SAP_VERIFIED';
  if (phase === PHASES.ACTIVITY) return 'LEARNING';
  return 'LAUNCHED';
}

// ── Session creation (called from ltiService after JWT validation) ────────────

export async function createSession(ltiContext: {
  canvasUuid: string; ltiContextId: string; ltiResourceLinkId: string;
  agsEndpoint: string; lisResultSourcedId: string; moduleId: string;
  ltiSub?: string; returnUrl?: string;
  /** A test course (docs/decisions/2026-12-test-mode.md). Canvas launches decide it per course;
   *  other callers (the dev launchpad, tests) get the server's mode. */
  testMode?: boolean;
}, opts: { sessionKey?: string } = {}): Promise<{ sessionToken: string; redirectPhase: number; sessionKey: string }> {

  const testMode = ltiContext.testMode ?? serverMode() === 'test';
  // The lifecycle test module works only in a test course. Refused first, so even an old test
  // session cannot be resumed outside one.
  const isTestModule = ltiContext.moduleId === TEST_LIFECYCLE_MODULE_ID;
  if (isTestModule && !testMode)
    throw new Error('TEST_ACTIVITY_DISABLED: the lifecycle test activity was launched outside a test course');

  // Resume path 1 — opaque session key. In production this is the value
  // CAP writes to the Canvas grade column (invisible to the student) via
  // AGS; on relaunch the platform sends it back and it reconnects the
  // launch to this session record without exposing student identity.
  // In dev, the launchpad plays Canvas's role and passes ?key=.
  let existing: any = null;
  if (opts.sessionKey) {
    existing = await sessionDb.findBySessionKey(opts.sessionKey);
    // A key is only authoritative for its own module — a stale/foreign key
    // must not hijack a different module's session.
    if (existing && existing.moduleId !== ltiContext.moduleId) existing = null;
    if (existing) logger.info(EVENTS.SESSION_RESUMED, { sessionId: existing.sessionId, via: 'sessionKey' });
  }

  // Resume path 2 — fallback identity lookup (includes SAVED — a paused
  // session is resumable while its account is still held)
  if (!existing)
    existing = await sessionDb.findActiveSession(ltiContext.canvasUuid, ltiContext.moduleId);

  if (existing) {
    // The course's mode is read at every launch, so marking or unmarking a test course takes
    // effect at the next launch.
    const updates: Record<string, unknown> = { lastActivityAt: now(), testMode };
    // Backfill — sessions created before sessionKey existed get one on
    // first resume so every live session has a resume link.
    if (!existing.sessionKey) updates.sessionKey = `sk-${uuidv4()}`;
    // Refresh the parameter binding from the account's current param row —
    // values belong to the pooled account, so a recipe/params update since
    // the session was created should be picked up rather than leaving
    // literal {key} placeholders for the student.
    if (existing.sapUsername) {
      const params = await paramDb.getParams(sessionRecipeId(existing), existing.sapUsername);
      if (JSON.stringify(params) !== JSON.stringify(existing.parameters))
        updates.parameters = params;
    }
    if (existing.state === 'SAVED') {
      updates.state = stateForPhase(existing.phaseReached);
      updates.ttl   = ttlIn(SESSION_TTL_HOURS * 3600);
      delete existing.savedAt;
    }
    await sessionDb.updateSession(existing.sessionId, updates);
    logger.info(EVENTS.SESSION_RESUMED, { sessionId: existing.sessionId, phase: existing.phaseReached, wasSaved: existing.state === 'SAVED' });
    const token = await issueSessionToken({
      sessionId: existing.sessionId, tempUserId: existing.tempUserId,
      moduleId: existing.moduleId,   currentPhase: existing.phaseReached,
      canvasUuid: existing.canvasUuid,
      ...(testMode ? { testMode: true } : {}),
    });
    // B3: the completion record learns about this launch (and retries any
    // grade still owed) — never blocks or breaks the resume.
    await noteLaunch({ ...ltiContext, attemptNumber: existing.attemptNumber });
    return { sessionToken: token, redirectPhase: existing.phaseReached,
             sessionKey: (updates.sessionKey ?? existing.sessionKey) as string };
  }

  // A module without fixed check-in questions is incomplete (WP8 part A): refuse before
  // anything is created, so no session, SAP account or simulator instance is used up.
  if (!(await moduleReady(ltiContext.moduleId))) {
    logger.warn(EVENTS.ACTIVITY_NOT_READY, { moduleId: ltiContext.moduleId });
    throw new ActivityNotReady();
  }

  // The activity's module (WP8 part B): its recipe and parameters. Pinned on the session.
  const recipeModuleId = recipeIdOf(await moduleConfigDb.getConfig(ltiContext.moduleId), ltiContext.moduleId);

  // Reclaim accounts held by dead sessions before taking a fresh one
  await sweepStaleSessions();

  // Activity kind decides where this student's parameters come from:
  // sim activities take them from the learner's scoped simulator instance
  // (no pool account); live/stub activities take a pooled SAP account's
  // param row (§4, B4 — keep this branch small; LTI work shares the file).
  const sessionId  = uuidv4();
  const tempUserId = generateTempUserId();
  // The active recipe of the activity's module. Loaded before the SAP account: a real-SAP
  // activity without per-student parameters takes no pool account (the student signs in
  // to the WebGUI with their own SAP user; docs/decisions/2027-01-sap-webgui-activities.md).
  const recipe = await recipeDb.getActiveRecipe(recipeModuleId);
  // The test module takes no SAP account and has no parameters: it is a placeholder.
  const { kind: activityKind, definition } = isTestModule
    ? { kind: 'test' as const, definition: undefined }
    : await resolveActivity(ltiContext.moduleId);

  let sapUsername: string | undefined;
  let parameters:  Record<string, string>;
  if (isTestModule || activityKind === 'survey') {
    // A survey hands the student to Qualtrics (WP7): no SAP account, no parameters.
    parameters = {};
  } else if (activityKind === 'sim') {
    if (!definition) throw new Error('SIM_NOT_CONFIGURED');
    const instance = await getOrCreateSimInstance(
      { learnerKey: ltiContext.canvasUuid, activityId: ltiContext.moduleId }, definition);
    parameters = toRecipeParameters(instance);
  } else if (!recipe?.parameters?.length) {
    parameters = {};
  } else {
    sapUsername = await acquireSapAccount(sessionId);
    parameters  = await paramDb.getParams(recipeModuleId, sapUsername);
    if (!Object.keys(parameters).length)
      logger.warn(EVENTS.PARAMS_MISSING, { moduleId: ltiContext.moduleId, sapUsername });
  }
  const started     = now();

  const session = {
    sessionId, tempUserId, moduleId: ltiContext.moduleId,
    recipeModuleId,
    // Opaque resume key — returned to the platform (Canvas grade column in
    // production, launchpad localStorage in dev) so an interrupted/saved
    // session reconnects without carrying any student identifier.
    sessionKey:    `sk-${uuidv4()}`,
    recipeId:      recipe?.recipeId ?? null,
    recipeVersion: recipe?.version  ?? 1,
    state:      'LAUNCHED' as const,
    phaseReached: PHASES.CHECKIN,
    attemptNumber: 1,
    completedBlockIds: [] as string[],
    // Opaque learner key (HMAC of iss+sub, see identity/learnerKey.ts) —
    // the field keeps its historical name to match the DynamoDB GSI.
    canvasUuid:         ltiContext.canvasUuid,   // resume lookup
    ltiSub:             ltiContext.ltiSub,       // raw LTI sub — server-side only, grade write-back
    ltiContextId:       ltiContext.ltiContextId,
    ltiResourceLinkId:  ltiContext.ltiResourceLinkId,
    agsEndpoint:        ltiContext.agsEndpoint,
    lisResultSourcedId: ltiContext.lisResultSourcedId,
    returnUrl:          ltiContext.returnUrl,   // server-side only — B5's "Return to Canvas"
    // server-side only — never sent to browser; sim activities take no pool account
    ...(sapUsername ? { sapUsername } : {}),
    activityKind,         // 'sim' runs the embedded simulator; 'live' the SAP pool
    parameters,           // this student's assigned values ({key} placeholders)
    testMode,             // launched in a test course
    startedAt: started,
    lastActivityAt: started,
    ttl: ttlIn(SESSION_TTL_HOURS * 3600),
  };

  await sessionDb.putSession(session);
  logger.info(EVENTS.SESSION_CREATED, { sessionId, moduleId: ltiContext.moduleId });
  if (sapUsername) logger.info(EVENTS.SAP_USER_ASSIGNED, { sessionId, sapUsername });

  const token = await issueSessionToken({
    sessionId, tempUserId, moduleId: ltiContext.moduleId,
    currentPhase: PHASES.CHECKIN, canvasUuid: ltiContext.canvasUuid,
    ...(testMode ? { testMode: true } : {}),
  });

  await noteLaunch({ ...ltiContext, attemptNumber: 1 });
  return { sessionToken: token, redirectPhase: PHASES.CHECKIN, sessionKey: session.sessionKey };
}

// ── Stale-session sweep ───────────────────────────────────────────────────────
//
// Lazy sweeper — runs inside createSession before a pool claim, which is the
// only place exhaustion hurts. An in-progress session idle for 24h is
// INTERRUPTED and its SAP account released; a SAVED session idle for 7 days
// gets the same treatment. (A scheduled Lambda can call this later.)

async function sweepStaleSessions(): Promise<void> {
  const sessions   = await sessionDb.listSessions();
  const nowMs      = Date.now();
  const staleMs    = INTERRUPT_AFTER_HRS * 3600 * 1000;
  const savedMaxMs = SAVED_TTL_DAYS * 24 * 3600 * 1000;

  for (const s of sessions as any[]) {
    const stale =
      (IN_PROGRESS.has(s.state) && nowMs - Date.parse(s.lastActivityAt ?? s.startedAt) > staleMs) ||
      (s.state === 'SAVED'       && nowMs - Date.parse(s.savedAt ?? s.lastActivityAt ?? s.startedAt) > savedMaxMs);
    if (!stale) continue;

    await sessionDb.updateSession(s.sessionId, { state: 'INTERRUPTED' });
    logger.info(EVENTS.SESSION_INTERRUPTED, { sessionId: s.sessionId, priorState: s.state });
    if (s.sapUsername) {
      await releaseSapAccount(s.sapUsername);
      logger.info(EVENTS.SAP_USER_RELEASED, { sessionId: s.sessionId, sapUsername: s.sapUsername, reason: 'interrupted' });
    }
  }
}

// ── Route handlers ────────────────────────────────────────────────────────────

export async function getSession(req: Request, res: Response): Promise<void> {
  const session = await sessionDb.getSession(req.params.id);
  if (!session) { res.status(404).json({ error: 'SESSION_NOT_FOUND' }); return; }
  // Strip server-side-only fields before returning to browser.
  // `parameters` stays — they are this student's own assignment values.
  const {
    sapUsername: _sap, canvasUuid: _cu, ltiSub: _sub,
    agsEndpoint: _ags, lisResultSourcedId: _lis, returnUrl: _ret, ...safeSession
  } = session as any;
  // The WebGUI's address is server config (SAP_WEBGUI_URL), never in a recipe or the repo.
  res.json({ ...safeSession, webguiUrl: webguiUrl() });
}

/**
 * GET /session/status — what the landing page in the Canvas frame shows.
 *
 * The session comes from the token, never from the address, and the answer is
 * always 200: a finished or expired session is "ended", not a 404. The landing page
 * polls this, and a 404 would make the shared client throw the whole frame to
 * another page. It returns a status and a phase number only: no identifiers, no
 * addresses, no answers.
 */
export async function getLandingStatus(req: Request, res: Response): Promise<void> {
  const token = req.session!;
  const [session, cfg] = await Promise.all([
    sessionDb.getSession(token.sessionId) as Promise<any>,
    moduleConfigDb.getConfig(token.moduleId),
  ]);
  const kind = token.moduleId === TEST_LIFECYCLE_MODULE_ID ? 'test'
    : cfg.activityKind === 'survey' ? 'survey' : 'activity';
  const live = !!session && !['COMPLETED', 'EXPIRED', 'INTERRUPTED'].includes(session.state);
  // Signed into the token at launch: this launch came from a test course.
  const testMode = token.testMode === true;

  // S1 (WP7): a finished activity reads as Completed, from the durable completion record, even
  // after the session is gone or on a relaunch days later. A failed read only loses this line.
  let record: any = null;
  if (token.canvasUuid) {
    try { record = await completionDb.get(token.canvasUuid, token.moduleId); }
    catch (err) { logger.warn(EVENTS.COMPLETION_RECORD_FAILED, { what: 'landing-status', error: String(err) }); }
  }
  if (record?.status === 'completed') {
    const grade = record.gradeState === 'posted' ? 'posted'
      : record.gradeState === 'pending' || record.gradeState === 'failed' ? 'pending' : 'none';
    // A survey is never opened again once completed (one counted response). Another activity
    // may be opened again while this launch's session is live.
    res.json({ status: 'completed', kind, grade, canOpen: kind !== 'survey' && live, testMode });
    return;
  }

  if (!live) { res.json({ status: 'ended', kind, testMode }); return; }
  const phaseReached = Number(session.phaseReached) || PHASES.CHECKIN;
  const status =
    session.state === 'SAVED'         ? 'saved' :
    phaseReached <= PHASES.CHECKIN    ? 'not_started' :
                                        'in_progress';
  res.json({ status, kind, phaseReached, attemptNumber: session.attemptNumber ?? 1, testMode });
}

export async function submitCheckin(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { responses } = req.body;

  await sessionDb.updateSession(id, {
    state: 'LEARNING', phaseReached: PHASES.ACTIVITY,
    checkinResponses: responses,
    lastActivityAt: now(),
  });

  logger.info(EVENTS.CHECKIN_COMPLETED, { sessionId: id, questionCount: responses.length });
  res.json({ ok: true, nextPhase: PHASES.ACTIVITY });
}

export async function initiateSapVerification(req: Request, res: Response): Promise<void> {
  const session = await sessionDb.getSession(req.params.id);
  if (!session) { res.status(404).json({ error: 'SESSION_NOT_FOUND' }); return; }

  await sessionDb.updateSession(req.params.id, { state: 'SAP_PENDING', lastActivityAt: now() });
  logger.info(EVENTS.SAP_VERIFICATION_START, { sessionId: req.params.id });

  // Fire-and-forget — client polls verify-status
  runSapVerification(session).catch(console.error);

  res.json({ ok: true, status: 'SAP_PENDING' });
}

async function runSapVerification(session: any) {
  const sessionId = session.sessionId;
  try {
    // Activity kind decides the check: sim activities verify the learner's
    // scoped sim documents; live/stub activities query SAP for the pooled
    // account's documents. Either way pass/fail comes from `passed` —
    // allPresent alone would let a wrong net value slip through.
    const { kind, definition } = await resolveActivity(session.moduleId);

    // A real-SAP activity checks the student's answers to its checkpoints until SAP can be
    // queried (services/activity/checkpoints.ts). One with no checkpoints yet passes.
    const recipe = kind === 'sim' ? null : await recipeDb.getActiveRecipe(sessionRecipeId(session));
    if (recipe && (usesWebgui(recipe) || checkpointBlocks(recipe).length)) {
      const result = checkpointVerification(recipe, session.checkpoints);
      if (result.passed) {
        await sessionDb.updateSession(sessionId, {
          state: 'SAP_VERIFIED', phaseReached: PHASES.CHECKOUT,
          sapVerifiedAt: now(), lastActivityAt: now(),
        });
        logger.info(EVENTS.SAP_VERIFICATION_PASS, { sessionId, via: 'checkpoints' });
      } else {
        await sessionDb.updateSession(sessionId, {
          state: 'LEARNING', sapVerificationError: { items: result.items }, lastActivityAt: now(),
        });
        logger.warn(EVENTS.SAP_VERIFICATION_FAIL, { sessionId, missing: result.items.map(i => i.key), via: 'checkpoints' });
      }
      return;
    }

    if (kind === 'sim') {
      if (!definition) throw new Error('SIM_NOT_CONFIGURED');
      const result = await verifySimActivity(
        { learnerKey: session.canvasUuid, activityId: session.moduleId }, definition);

      if (result.passed) {
        await sessionDb.updateSession(sessionId, {
          state: 'SAP_VERIFIED', phaseReached: PHASES.CHECKOUT,
          sapVerifiedAt: now(), sapDocRefs: result.foundDocs,
          lastActivityAt: now(),
        });
        logger.info(EVENTS.SAP_VERIFICATION_PASS, { sessionId, docs: result.foundDocs, via: 'sim' });
      } else {
        // `items` are student-safe messages for the retry UI (F2); they name
        // what to recheck, never the expected value.
        await sessionDb.updateSession(sessionId, {
          state: 'LEARNING',
          sapVerificationError: { items: result.items, missingTypes: result.missingTypes },
          lastActivityAt: now(),
        });
        logger.warn(EVENTS.SAP_VERIFICATION_FAIL, { sessionId, missingTypes: result.missingTypes, via: 'sim' });
      }
      return;
    }

    // TODO: load requiredDocTypes from module config
    const requiredDocTypes = ['VA11', 'VA21', 'VA01'];
    const result = await verifySapDocuments(session.sapUsername, requiredDocTypes);
    const passed = result.passed ?? result.allPresent;

    if (passed) {
      await sessionDb.updateSession(sessionId, {
        state: 'SAP_VERIFIED', phaseReached: PHASES.CHECKOUT,
        sapVerifiedAt: now(), sapDocRefs: result.foundDocs,
        lastActivityAt: now(),
      });
      logger.info(EVENTS.SAP_VERIFICATION_PASS, { sessionId, docs: result.foundDocs });
    } else {
      await sessionDb.updateSession(sessionId, { state: 'LEARNING', sapVerificationError: { missingTypes: result.missingTypes, items: result.items }, lastActivityAt: now() });
      logger.warn(EVENTS.SAP_VERIFICATION_FAIL, { sessionId, missingTypes: result.missingTypes });
    }
  } catch (err) {
    await sessionDb.updateSession(sessionId, { state: 'LEARNING', sapVerificationError: { error: String(err) }, lastActivityAt: now() });
    logger.error(EVENTS.SAP_VERIFICATION_ERROR, { sessionId, error: String(err) });
  }
}

export async function getSapVerificationStatus(req: Request, res: Response): Promise<void> {
  const session = await sessionDb.getSession(req.params.id);
  if (!session) { res.status(404).json({ error: 'SESSION_NOT_FOUND' }); return; }
  res.json({ status: session.state, sapVerificationError: (session as any).sapVerificationError });
}

// Lightweight progress checkpoint — the student app posts here on each
// step advance / instruction toggle, so an interrupted OR explicitly
// saved session restores exact position (step + ticked items), not just
// the coarse phase.
export async function saveProgress(req: Request, res: Response): Promise<void> {
  const session = await sessionDb.getSession(req.params.id);
  if (!session) { res.status(404).json({ error: 'SESSION_NOT_FOUND' }); return; }
  const { activityStep, instructionDone } = req.body ?? {};
  await sessionDb.updateSession(req.params.id, {
    ...(typeof activityStep === 'number' ? { activityStep } : {}),
    ...(instructionDone ? { instructionDone } : {}),
    lastActivityAt: now(),
  });
  res.json({ ok: true });
}

export async function saveSession(req: Request, res: Response): Promise<void> {
  const session = await sessionDb.getSession(req.params.id);
  if (!session) { res.status(404).json({ error: 'SESSION_NOT_FOUND' }); return; }
  if (session.state === 'COMPLETED') { res.status(409).json({ error: 'SESSION_ALREADY_COMPLETED' }); return; }

  await sessionDb.updateSession(req.params.id, {
    state: 'SAVED', savedAt: now(), lastActivityAt: now(),
    ttl: ttlIn(SAVED_TTL_DAYS * 24 * 3600),
  });
  logger.info(EVENTS.SESSION_SAVED, { sessionId: req.params.id });
  // The SAP account stays assigned — resume via relaunch within SAVED_TTL_DAYS.
  // sessionKey is returned so the platform-side record (Canvas grade column;
  // launchpad localStorage in dev) holds the resume link.
  res.json({ ok: true, resumeWithinDays: SAVED_TTL_DAYS, sessionKey: (session as any).sessionKey });
}

export async function completeSession(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { evaluation, transcript } = req.body;
  const session = await sessionDb.getSession(id);
  if (!session) { res.status(404).json({ error: 'SESSION_NOT_FOUND' }); return; }

  // Recompute the verdict from the numeric scores + module thresholds —
  // the posted evaluation is client-supplied, so badgeAwarded must be
  // authoritative server-side.
  const ratings = evaluation.dimensionRatings ?? evaluation.dimensions ?? [];
  const cfg = await moduleConfigDb.getConfig(session.moduleId)
    .catch(() => ({ moduleId: session.moduleId, ...DEFAULT_THRESHOLDS }));
  const overallScore = typeof evaluation.overallScore === 'number'
    ? evaluation.overallScore
    : ratings.length
      ? Math.round(ratings.reduce((a: number, d: any) => a + (d.score ?? 0), 0) / ratings.length)
      : 0;
  const badgeAwarded = overallScore >= cfg.overallMin
    && ratings.every((d: any) => (d.score ?? 0) >= cfg.dimensionFloor);

  await sessionDb.updateSession(id, { state: 'COMPLETED', completedAt: now() });
  logger.info(EVENTS.ASSESSMENT_COMPLETE, { sessionId: id, badgeAwarded, overallScore });

  // Persist the de-identified attempt for research + threshold tuning before
  // the session record is destroyed. No canvasUuid/tempUserId is stored.
  await evalDb.saveAttempt({
    attemptId:     id,
    moduleId:      session.moduleId,                 // the activity
    recipeModuleId: sessionRecipeId(session),        // its module, so research can compare across activities
    recipeVersion: (session as any).recipeVersion ?? 1,
    attemptNumber: (session as any).attemptNumber ?? 1,
    evaluation:    { ...evaluation, overallScore, badgeAwarded },
    transcript:    (transcript ?? []).filter((t: any) => !t.hidden)
                     .map(({ role, content }: any) => ({ role, content })),
    completedAt:   now(),
    ttl:           recordExpiry(null),             // the fixed date, or none (config/retention.ts)
  }).catch(err => logger.error('EVAL_RECORD_FAILED', { sessionId: id, error: String(err) }));

  await finishSession(session, badgeAwarded);

  res.json({ ok: true });
}

/**
 * The shared tail of every completion: post the grade, issue the badge, release the SAP
 * account, destroy the session. completeSession calls it after recording the research
 * attempt; the lifecycle test activity calls it WITHOUT one and with no badge (a test must
 * not write research data or issue credentials). The caller marks the session COMPLETED first.
 *
 * Completion is all-or-nothing points in Canvas (docs/decisions/2026-10-canvas-lti-atec.md):
 * 1.0 or 0.0, no partial credit. `gradePosted` says whether the grade post succeeded, so a
 * caller can report it. `gradeError` is a redacted description of a failure (step, HTTP status,
 * the start of Canvas's answer): only the lifecycle test route returns it, and real completion
 * ignores it, so a student never sees it.
 *
 * `keepOnGradeFailure` (the lifecycle test activity only) leaves the session in place when the
 * grade post fails, so the post can be repeated without a new launch. Real completion still
 * deletes the session whatever happens; the durable record that fixes that is task B3.
 * `postOnFail` (the lifecycle test activity only) posts the 0.0 anyway — real completion
 * posts only on a pass (Kent, 2026-12-15), and a failed attempt records 'not_passed'.
 */
export async function finishSession(
  session: any, badgeAwarded: boolean, opts: { badge?: boolean; keepOnGradeFailure?: boolean; postOnFail?: boolean } = {},
): Promise<{ score: number; gradePosted: boolean; gradeError?: GradeFailure }> {
  const score = badgeAwarded ? 1.0 : 0.0;
  const issuingBadge = badgeAwarded && (opts.badge ?? true);

  // Posting policy (Kent, 2026-12-15): a failed attempt posts nothing — the
  // gradebook line stays empty until a pass. The lifecycle test activity is
  // the exception (postOnFail): it may still post 0.0 in the dev course.
  const willPost = score === 1.0 || (opts.postOnFail ?? false);

  // B3: write the durable completion record BEFORE the post is attempted, so
  // a crash or Canvas outage mid-post still leaves a retryable record. The
  // session is deleted below either way; the record is what survives.
  await recordCompletion(session, score, badgeAwarded, willPost);

  // Post-completion workflow (parallel where possible)
  const [grade] = await Promise.allSettled([
    willPost ? postGradeToCanvas(session, score) : Promise.resolve(),
    issuingBadge ? issueBadge(session) : Promise.resolve(),
  ]);
  const gradeError = grade.status === 'rejected' ? describeGradeFailure(grade.reason) : undefined;
  // Only an attempt that started a grade cycle has an outcome to record. An attempt that posts
  // nothing must not touch the record's grade state: it may still owe an earlier pass, which
  // would otherwise be marked posted (pre-launch row 33).
  if (willPost && session.agsEndpoint) await recordGradeOutcome(session, gradeError);

  // A test session whose post failed stays, so the post can be repeated.
  if (gradeError && opts.keepOnGradeFailure) return { score, gradePosted: false, gradeError };

  // Release SAP account back to pool (reset is a stub until real SAP lands)
  if (session.sapUsername) {
    await releaseSapAccount(session.sapUsername);
    logger.info(EVENTS.SAP_USER_RELEASED, { sessionId: session.sessionId, sapUsername: session.sapUsername });
  }

  // Destroy session record (FERPA — no persistent student data)
  await sessionDb.deleteSession(session.sessionId);
  logger.info(EVENTS.SESSION_COMPLETED, { sessionId: session.sessionId, score, badgeAwarded: issuingBadge });
  return { score, gradePosted: willPost && !gradeError, ...(gradeError ? { gradeError } : {}) };
}

export async function createRetry(req: Request, res: Response): Promise<void> {
  // The parent session may already be deleted (sessions are destroyed on
  // completion). Fall back to the session-token claims + request body.
  const parent = await sessionDb.getSession(req.params.id);
  const claims = req.session!;

  if (!parent && claims.sessionId !== req.params.id) {
    res.status(404).json({ error: 'SESSION_NOT_FOUND' });
    return;
  }
  // A survey has no conversation to retry, and one counted response per student (WP7 §5a).
  if ((await moduleConfigDb.getConfig(parent?.moduleId ?? claims.moduleId)).activityKind === 'survey') {
    res.status(409).json({ error: { code: 'NOT_RETRYABLE', message: 'A survey cannot be retried.' } });
    return;
  }

  // If the parent is still alive it still holds a SAP account — release it
  // so a retry of an in-progress session can't leak a pool slot.
  if (parent?.sapUsername) {
    await releaseSapAccount(parent.sapUsername);
    await sessionDb.updateSession(req.params.id, { state: 'INTERRUPTED' });
  }

  // Remediation target: retry the conversation (default) or revisit the
  // activity and re-verify. Either way it's a fresh session + fresh account.
  const toPhase    = req.body?.toPhase === PHASES.ACTIVITY ? PHASES.ACTIVITY : PHASES.CHECKOUT;
  const moduleId   = parent?.moduleId ?? claims.moduleId;
  const recipeModuleId = parent ? sessionRecipeId(parent)
    : recipeIdOf(await moduleConfigDb.getConfig(moduleId), moduleId);

  // TODO: enforce retry limit from module config
  const newSessionId = uuidv4();
  const learnerKey   = parent?.canvasUuid ?? claims.canvasUuid;

  // Sim activities take no pool account; parameters come from the learner's
  // sim instance, which persists under the learner+activity scope — so a
  // retry KEEPS the student's documents (§7.2) and re-resolves the same
  // per-learner assignment.
  const { kind: activityKind, definition } = await resolveActivity(moduleId);
  let sapUsername: string | undefined;
  let parameters:  Record<string, string>;
  if (activityKind === 'sim') {
    if (!definition || !learnerKey) throw new Error('SIM_NOT_CONFIGURED');
    const instance = await getOrCreateSimInstance(
      { learnerKey, activityId: moduleId }, definition);
    parameters = toRecipeParameters(instance);
  } else if (!(await recipeDb.getActiveRecipe(recipeModuleId))?.parameters?.length) {
    // A real-SAP activity without per-student parameters takes no pool account (as in createSession).
    parameters = {};
  } else {
    sapUsername = await acquireSapAccount(newSessionId);
    parameters  = await paramDb.getParams(recipeModuleId, sapUsername);
  }

  const retrySession = {
    ...(parent ?? {}),
    sessionId:         newSessionId,
    sessionKey:        `sk-${uuidv4()}`,   // fresh key — the parent's key stays with the dead session
    tempUserId:        parent?.tempUserId ?? claims.tempUserId,
    moduleId,
    recipeModuleId,
    canvasUuid:        parent?.canvasUuid ?? claims.canvasUuid,
    state:             toPhase === PHASES.CHECKOUT ? 'SAP_VERIFIED' as const : 'LEARNING' as const,
    phaseReached:      toPhase,
    attemptNumber:     (parent?.attemptNumber ?? req.body.attemptNumber ?? 1) + 1,
    priorSessionId:    req.params.id,
    // Never the parent's: that account was released above.
    sapUsername,
    activityKind,
    parameters,
    // Revisiting the activity answers its checkpoints again; a conversation retry keeps them.
    checkpoints:       toPhase === PHASES.CHECKOUT ? parent?.checkpoints : undefined,
    completedBlockIds: toPhase === PHASES.CHECKOUT ? (parent?.completedBlockIds ?? []) : [],
    startedAt:         now(),
    lastActivityAt:    now(),
    savedAt:           undefined,
    completedAt:       undefined,
    transcript:        undefined,
    activityStep:      undefined,
    instructionDone:   undefined,
    evaluation:        undefined,
    sapVerificationError: undefined,
    ttl:               ttlIn(SESSION_TTL_HOURS * 3600),
  };

  await sessionDb.putSession(retrySession);
  logger.info(EVENTS.RETRY_CREATED, { sessionId: newSessionId, priorSessionId: req.params.id, toPhase });

  const token = await issueSessionToken({
    sessionId: newSessionId, tempUserId: retrySession.tempUserId,
    moduleId: retrySession.moduleId, currentPhase: toPhase,
    canvasUuid: retrySession.canvasUuid,
    ...(claims.testMode === true ? { testMode: true } : {}),
  });

  res.json({ sessionToken: token, redirectPhase: toPhase, sessionKey: retrySession.sessionKey });
}
