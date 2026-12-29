/**
 * ltiService.ts
 *
 * Handles the LTI 1.3 OIDC login initiation and launch JWT validation.
 * Uses the `jose` library for JWT operations.
 *
 * Flow:
 *   1. Canvas GET or POST /lti/oidc/login → CAP issues a state and nonce and redirects to
 *      Canvas's authorization address
 *   2. Canvas POST /lti/launch → CAP verifies the launch (launchVerification.ts), creates the
 *      session and redirects the browser into the student app
 */
import { Request, Response } from 'express';
import { createSession }     from '../orchestrator/orchestratorService';
import { deriveLearnerKey }  from '../identity/learnerKey';
import { logger }            from '../eventLogger';
import { EVENTS }            from '@cap/shared';
import { randomBytes }       from 'crypto';
import { issueLoginState, verifyLaunch, LaunchRefused } from './launchVerification';
import { resolveActivity } from './activityBinding';
import { issueSetupTicket, renderPicker, renderNotSetUp, renderNotReady } from './setupPage';
import { ActivityNotReady } from '../assessment/moduleReadiness';
import { contextPart } from '../../db/bindingDb';
import { isStaffLaunch, isTestCourse } from './testMode';
import { issueLaunchCodeForToken } from '../identity/launchCode';

// LTI claim names (IMS spec URIs) used by the launch handlers below.
const CUSTOM_CLAIM             = 'https://purl.imsglobal.org/spec/lti/claim/custom';
const MESSAGE_TYPE_CLAIM       = 'https://purl.imsglobal.org/spec/lti/claim/message_type';
const LAUNCH_PRESENTATION_CLAIM = 'https://purl.imsglobal.org/spec/lti/claim/launch_presentation';
const AGS_ENDPOINT_CLAIM       = 'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint';

// The AGS scopes defined by the IMS spec (the Score service is write-only,
// so there is no score.readonly). Only these fixed names are reported, as
// booleans — never the raw scope strings — plus a count of any others, so an
// unexpected scope stays visible without logging its text.
const AGS_SCOPE_FLAGS: Record<string, string> = {
  lineitem:         'https://purl.imsglobal.org/spec/lti-ags/scope/lineitem',
  lineitemReadonly: 'https://purl.imsglobal.org/spec/lti-ags/scope/lineitem.readonly',
  score:            'https://purl.imsglobal.org/spec/lti-ags/scope/score',
  resultReadonly:   'https://purl.imsglobal.org/spec/lti-ags/scope/result.readonly',
};

const asRecord = (v: unknown): Record<string, any> =>
  (typeof v === 'object' && v !== null ? v : {}) as Record<string, any>;

// document_target and message_type are spec-defined enums. Even in a verified
// token they are free text, so only recognized values are logged — anything else becomes
// 'other', and a missing value stays undefined. Truncation alone would still
// let arbitrary text (including newlines that forge log lines) into CloudWatch.
// Values per the LTI Core spec: document_target MUST be one of frame, iframe
// or window; message_type names the launch kind (DataPrivacyLaunchRequest is
// the LTI data-privacy service's type). Anything else becomes 'other'.
const DOCUMENT_TARGETS: ReadonlySet<string> = new Set(['frame', 'iframe', 'window']);
const MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'LtiResourceLinkRequest',
  'LtiDeepLinkingRequest',
  'LtiSubmissionReviewRequest',
  'DataPrivacyLaunchRequest',
]);

const specEnum = (v: unknown, allowed: ReadonlySet<string>): string | undefined =>
  typeof v === 'string' && v ? (allowed.has(v) ? v : 'other') : undefined;

// Custom parameter names are free text too. Only names in a
// conservative character set are logged (bounded length, capped count); the
// rest collapse to '<invalid>'. Names are developer-chosen labels, not user
// data — but the platform could put anything there, including text
// shaped to look like a log entry.
const SAFE_PARAM_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
const MAX_PARAM_NAMES  = 32;

/**
 * B0 launch observation (docs/work-packages/wp6-orchestration-testing-costs.md):
 * what an assignment launch actually carries, for the grade-return design
 * (B3–B5). Records presence flags plus a few bounded, non-sensitive values
 * (spec enum names, scope booleans, custom parameter NAMES). Never logs claim
 * values that identify anyone or anywhere: no iss, sub, login_hint, URLs,
 * line item addresses, deployment/client IDs, or custom parameter values.
 * Runs only on a verified launch, but every field still stays a flag, a fixed
 * spec name, or an allowlisted enum value: the values are free text.
 */
function launchClaimsSummary(claims: Record<string, any>) {
  const ags        = asRecord(claims[AGS_ENDPOINT_CLAIM]);
  const lineitem   = typeof ags.lineitem === 'string' && ags.lineitem ? ags.lineitem : undefined;
  const scopes     = Array.isArray(ags.scope) ? ags.scope.filter((s: unknown) => typeof s === 'string') : [];
  const presentation = asRecord(claims[LAUNCH_PRESENTATION_CLAIM]);
  const custom     = asRecord(claims[CUSTOM_CLAIM]);

  // Does the grade address sit on the platform's own host? DIAGNOSTIC ONLY —
  // never authorization (the grade client has its own host allowlist). Compares
  // against LTI_PLATFORM_URL only: Canvas's issuer host may legitimately differ
  // from the AGS service host, so it is never a fallback. The host itself is
  // never logged; null when either side cannot be parsed or the env is unset.
  let lineitemOnPlatformHost: boolean | null = null;
  const platformUrl = process.env.LTI_PLATFORM_URL;
  if (lineitem && platformUrl) {
    try {
      lineitemOnPlatformHost = new URL(lineitem).host === new URL(platformUrl).host;
    } catch { lineitemOnPlatformHost = null; }
  }

  const paramNames = Object.keys(custom).sort();

  return {
    hasLineitem:           !!lineitem,
    agsScopes: {
      ...Object.fromEntries(
        Object.entries(AGS_SCOPE_FLAGS).map(([key, uri]) => [key, scopes.includes(uri)])),
      otherCount: scopes.filter(s => !Object.values(AGS_SCOPE_FLAGS).includes(s)).length,
    },
    hasReturnUrl:          typeof presentation.return_url === 'string' && !!presentation.return_url,
    documentTarget:        specEnum(presentation.document_target, DOCUMENT_TARGETS),
    messageType:           specEnum(claims[MESSAGE_TYPE_CLAIM], MESSAGE_TYPES),
    customParamNames:      paramNames.slice(0, MAX_PARAM_NAMES)
                             .map(n => SAFE_PARAM_NAME.test(n) ? n : '<invalid>'),
    customParamOtherCount: Math.max(0, paramNames.length - MAX_PARAM_NAMES),
    lineitemOnPlatformHost,
  };
}

export async function handleOidcLogin(req: Request, res: Response): Promise<void> {
  // The LTI standard lets a platform start login with a GET or a POST (Canvas is reported to
  // send a POST), so read the parameters from the query and the form body. A repeated
  // parameter arrives as an array and is ignored rather than guessed at.
  const received = { ...(req.query as Record<string, unknown>), ...((req.body as Record<string, unknown>) ?? {}) };
  const param = (name: string): string | undefined =>
    typeof received[name] === 'string' ? (received[name] as string) : undefined;

  // Log which parameters arrived, never their values: login_hint identifies the user, and
  // log payloads can reach the audit table.
  logger.info(EVENTS.LTI_LAUNCH_RECEIVED, { method: req.method, params: Object.keys(received).sort() });

  const login_hint       = param('login_hint');
  const lti_message_hint = param('lti_message_hint');
  if (!login_hint) {
    throw Object.assign(new Error('LTI login request is missing login_hint.'),
      { statusCode: 400, code: 'LTI_BAD_LOGIN_REQUEST' });
  }
  const authBase = process.env.LTI_OIDC_AUTH_URL;
  if (!authBase || !process.env.LTI_CLIENT_ID || !process.env.LTI_REDIRECT_URI) {
    throw Object.assign(new Error('LTI is not configured on this server.'),
      { statusCode: 500, code: 'LTI_NOT_CONFIGURED' });
  }

  // A2: a random nonce, carried in a state CAP signs; checked at launch (launchVerification.ts).
  const { state, nonce } = await issueLoginState();

  const authUrl = new URL(authBase);
  authUrl.searchParams.set('scope',          'openid');
  authUrl.searchParams.set('response_type',  'id_token');
  authUrl.searchParams.set('response_mode',  'form_post');
  authUrl.searchParams.set('prompt',         'none');
  authUrl.searchParams.set('client_id',      process.env.LTI_CLIENT_ID!);
  authUrl.searchParams.set('redirect_uri',   process.env.LTI_REDIRECT_URI!);
  authUrl.searchParams.set('login_hint',     login_hint);
  if (lti_message_hint) authUrl.searchParams.set('lti_message_hint', lti_message_hint);
  authUrl.searchParams.set('state',          state);
  authUrl.searchParams.set('nonce',          nonce);

  res.redirect(authUrl.toString());
}

/**
 * Where a verified launch sends the browser. The landing page (/landing) decides for
 * itself: loaded inside a frame (a Canvas assignment) it shows the activity and a
 * button that opens it in a new tab; loaded as a whole window (the course navigation
 * link, or an assignment set to open in a new window) it passes straight on to the
 * activity. LTI_LANDING_PAGE=off sends everyone to the activity directly, as before.
 */
export function launchLandingPath(): '/landing' | '/launch' {
  return process.env.LTI_LANDING_PAGE?.trim().toLowerCase() === 'off' ? '/launch' : '/landing';
}

/** A short code shown to the student and written to the log line, so Kent can find the cause. */
const referenceCode = () => randomBytes(4).toString('hex').toUpperCase();

export async function handleLaunch(req: Request, res: Response): Promise<void> {
  const ref = referenceCode();
  try {
    // A1 + A2: nothing in the token is used until every check has passed.
    const claims = await verifyLaunch(req.body?.id_token, req.body?.state);

    // B0: record which launch claims arrived (presence only). Diagnostics must
    // never break a launch, so a failure here is swallowed.
    try {
      logger.info(EVENTS.LTI_LAUNCH_CLAIMS, launchClaimsSummary(claims));
    } catch { /* ignore */ }

    // Phase 1 launch data (docs/decisions/2026-10-canvas-lti-atec.md): learner = iss + sub.
    // The activity comes from the placement's binding (A7, activityBinding.ts).
    // No name/email/roster claims are read.
    const custom = claims[CUSTOM_CLAIM] ?? {};
    const { moduleId, source, linkRef, platformKey, linkKey, titles } = await resolveActivity(claims, custom);
    // Test course or production rules (docs/decisions/2026-12-test-mode.md).
    const testMode = await isTestCourse(platformKey, contextPart(linkKey));
    if (!moduleId) {
      // Not mapped yet (for example a new term's course copy). In production only staff may
      // choose; a student sees "not set up yet". In a test course anyone may choose.
      if (!testMode && !isStaffLaunch(claims)) {
        logger.info(EVENTS.LTI_LINK_SETUP_REFUSED, { linkRef });
        res.send(renderNotSetUp());
        return;
      }
      logger.info(EVENTS.LTI_LINK_SETUP_SHOWN, { linkRef, testMode });
      const t = { platformKey, linkKey, titles, testMode };
      res.send(await renderPicker(await issueSetupTicket(t), t));
      return;
    }

    const ltiContext = {
      canvasUuid:        deriveLearnerKey(String(claims.iss), String(claims.sub)),   // both checked by verifyLaunch
      ltiSub:            claims.sub,   // raw — server-side only, for grade write-back
      ltiContextId:      claims['https://purl.imsglobal.org/spec/lti/claim/context']?.id,
      ltiResourceLinkId: claims['https://purl.imsglobal.org/spec/lti/claim/resource_link']?.id,
      agsEndpoint:       claims['https://purl.imsglobal.org/spec/lti-ags/claim/endpoint']?.lineitem,
      lisResultSourcedId:claims['https://purl.imsglobal.org/spec/lti/claim/lis']?.result_sourcedid,
      returnUrl:         claims[LAUNCH_PRESENTATION_CLAIM]?.return_url,   // B5 "Return to Canvas"; server-side only
      moduleId,
      testMode,
    };

    logger.info(EVENTS.LTI_LAUNCH_VALIDATED, { moduleId: ltiContext.moduleId, activitySource: source, linkRef, testMode });

    const { sessionToken, redirectPhase } = await createSession(ltiContext);

    // Redirect the student into the React SPA with a one-time code, never the session token
    // (A3, launchCode.ts): the app exchanges the code for the token and holds it in memory.
    const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:3000';
    const code = await issueLaunchCodeForToken(sessionToken);
    res.redirect(`${frontendUrl}${launchLandingPath()}?code=${code}&phase=${redirectPhase}`);
  } catch (err) {
    if (err instanceof ActivityNotReady) {
      // Logged as ACTIVITY_NOT_READY by createSession; nothing was created.
      res.send(renderNotReady());
      return;
    }
    if (err instanceof LaunchRefused) {
      // The reason names which check failed; never the token, state, subject or an address.
      logger.warn(EVENTS.LTI_LAUNCH_FAILED, { reason: err.reason, ref });
      const serverSide = err.reason === 'NOT_CONFIGURED' || err.reason === 'KEYS_UNAVAILABLE';
      res.status(serverSide ? 503 : 400).send(failurePage(ref));
      return;
    }
    logger.error(EVENTS.LTI_LAUNCH_FAILED, { reason: 'INTERNAL', ref, error: String(err) });
    res.status(500).send(failurePage(ref));
  }
}

function failurePage(ref: string): string {
  return `LTI launch failed. Please try again from Canvas. If it keeps failing, give your instructor this reference: ${ref}`;
}
