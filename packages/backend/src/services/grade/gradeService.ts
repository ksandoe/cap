/**
 * gradeService.ts — The AGS grade client (work package 6 task B4).
 *
 * Posts a completion score to Canvas via LTI Advantage Assignment and Grade
 * Services. Two calls:
 *
 *   1. Token: POST to LTI_TOKEN_URL with grant_type=client_credentials and a
 *      client_assertion — a JWT signed with the tool's private key
 *      (LTI_PRIVATE_KEY, loaded from cap/lti-dev by secretsManager). Claims:
 *      iss and sub are the client ID, aud is the token address itself, a
 *      unique jti, short exp; the header's kid is LTI_KEY_ID or the public
 *      key's JWK thumbprint. The token is cached until shortly before it
 *      expires, and re-fetched once if a post comes back 401.
 *   2. Score: POST to the launch's line item address with "/scores" appended
 *      (before any query string), content type application/vnd.ims.lis.v1.score+json.
 *
 * Two rules stand above the mechanics (decision note §7a, Kent 2026-12-16):
 *   - The line item address comes from the UNVERIFIED launch token — it is
 *     only a claim. Its host must appear in LTI_GRADE_HOST_ALLOWLIST before
 *     anything (not even the token request) is sent. Fail closed.
 *   - A launch with no line item is "nothing to post", not an error.
 *
 * Posting policy ("only a pass posts") lives in the CALLER (finishSession):
 * this module posts whatever score it is handed, so the lifecycle test
 * activity can still post 0.0 in the dev course.
 *
 * Errors are thrown as GradeError naming the failed step (token / lineitem-host /
 * post / config) so the test page and the completion record can show why;
 * nothing sensitive is logged here — the reason code lives on the record.
 */
import crypto from 'crypto';
import axios from 'axios';
import { calculateJwkThumbprint, exportJWK, importPKCS8, SignJWT, type KeyLike } from 'jose';
import { logger } from '../eventLogger';
import { EVENTS } from '@cap/shared';
import { CANVAS_MODE } from '../../config/env';
import { GradeError } from './gradeDiagnostics';

const SCORE_SCOPE      = 'https://purl.imsglobal.org/spec/lti-ags/scope/score';
const ASSERTION_TYPE   = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const SCORE_MEDIA_TYPE = 'application/vnd.ims.lis.v1.score+json';
const TOKEN_TTL_SKEW_MS = 30_000;    // refresh this far before the stated expiry
const ASSERTION_TTL_S   = 300;

// ── signing key (cached: importing a PEM is not free) ───────────────────────

let signingKeyPromise: Promise<{ key: KeyLike; kid?: string }> | null = null;

function signingKey(): Promise<{ key: KeyLike; kid?: string }> {
  if (!signingKeyPromise) {
    signingKeyPromise = (async () => {
      const pem = process.env.LTI_PRIVATE_KEY;
      if (!pem) throw new GradeError('config', { message: 'LTI_PRIVATE_KEY is not configured' });
      try {
        const key = await importPKCS8(pem, 'RS256');
        // The kid must match the public key registered on Canvas's developer key.
        // LTI_KEY_ID wins ("none" sends no kid at all — an experiment tool while
        // Mir confirms what Canvas stored); otherwise the JWK thumbprint.
        const raw = process.env.LTI_KEY_ID;
        const kid = raw === 'none' ? undefined
          : raw || (await calculateJwkThumbprint(await exportJWK(key)));
        return { key, kid };
      } catch (err) {
        throw new GradeError('token', { message: 'The LTI private key could not be read' });
      }
    })();
    signingKeyPromise.catch(() => { signingKeyPromise = null; });   // don't cache a failure
  }
  return signingKeyPromise;
}

// ── access token (cached until shortly before expiry) ───────────────────────

let tokenCache: { value: string; expiresAt: number } | null = null;

async function accessToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && tokenCache && Date.now() < tokenCache.expiresAt - TOKEN_TTL_SKEW_MS)
    return tokenCache.value;

  const url      = process.env.LTI_TOKEN_URL;
  const clientId = process.env.LTI_CLIENT_ID;
  if (!url)      throw new GradeError('config', { message: 'LTI_TOKEN_URL is not configured' });
  if (!clientId) throw new GradeError('config', { message: 'LTI_CLIENT_ID is not configured' });

  const { key, kid } = await signingKey();
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', ...(kid ? { kid } : {}), typ: 'JWT' })
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(url)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${ASSERTION_TTL_S}s`)
    .sign(key);

  let res;
  try {
    res = await axios.post(url, new URLSearchParams({
      grant_type:            'client_credentials',
      client_assertion_type: ASSERTION_TYPE,
      client_assertion:      assertion,
      scope:                 SCORE_SCOPE,
    }), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 10_000,
    });
  } catch (err) {
    const e = err as any;
    // kid is a public identifier — safe to carry so the test page can show
    // what was actually sent when Canvas says KidNotFound.
    throw new GradeError('token', { status: e?.response?.status, code: e?.code, body: e?.response?.data, kid });
  }

  const token = res.data?.access_token;
  if (typeof token !== 'string' || !token)
    throw new GradeError('token', { message: 'The token answer carried no access_token', body: res.data });

  const expiresIn = typeof res.data?.expires_in === 'number' ? res.data.expires_in : 3600;
  tokenCache = { value: token, expiresAt: Date.now() + expiresIn * 1000 };
  return token;
}

// ── the grade address: allowlist before anything is sent ────────────────────

function scoresUrl(lineItemUrl: string): string {
  let url: URL;
  try { url = new URL(lineItemUrl); }
  catch { throw new GradeError('lineitem-host', { message: 'The grade address is not a readable address' }); }

  // Loopback is permitted so the fake Canvas in tests and local dev can post.
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(url.hostname.toLowerCase());
  if (url.protocol !== 'https:' && !loopback)
    throw new GradeError('lineitem-host', { message: 'The grade address is not https' });

  const allowlist = (process.env.LTI_GRADE_HOST_ALLOWLIST ?? '')
    .split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
  if (!allowlist.includes(url.hostname.toLowerCase()))
    throw new GradeError('lineitem-host', { message: 'The grade address is not on an allowed Canvas host' });

  url.pathname = url.pathname.replace(/\/+$/, '') + '/scores';
  return url.toString();
}

// ── the public entry point ──────────────────────────────────────────────────

export async function postGradeToCanvas(session: any, score: number): Promise<void> {
  // A launch with no line item (course-navigation placement) has nothing to
  // post — that is a fact of the placement, not an error.
  const lineItemUrl: string | undefined = session.agsEndpoint;
  if (!lineItemUrl) return;

  if (CANVAS_MODE === 'stub') {
    logger.info(EVENTS.GRADE_POSTED, { sessionId: session.sessionId, score, simulated: true });
    return;
  }

  // The host check runs BEFORE the token request: nothing is sent anywhere
  // until the address is known to be an allowed Canvas host.
  const url = scoresUrl(lineItemUrl);

  const post = (token: string) => axios.post(url, {
    userId:           session.ltiSub,   // AGS identifies the learner by LTI sub
    scoreGiven:       score,
    scoreMaximum:     1.0,
    activityProgress: 'Completed',
    gradingProgress:  'FullyGraded',
    timestamp:        new Date().toISOString(),
  }, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': SCORE_MEDIA_TYPE },
    timeout: 10_000,
  });

  try {
    let token = await accessToken();
    try {
      await post(token);
    } catch (err) {
      // An expired or rejected cached token earns one refresh + one retry.
      if ((err as any)?.response?.status !== 401) throw err;
      token = await accessToken(true);
      await post(token);
    }
    logger.info(EVENTS.GRADE_POSTED, { sessionId: session.sessionId, score });
  } catch (err) {
    const failure = err instanceof GradeError ? err
      : new GradeError('post', {
          status: (err as any)?.response?.status,
          code:   (err as any)?.code,
          body:   (err as any)?.response?.data,
        });
    // Step and status only — Canvas's answer is untrusted text and stays out of logs.
    logger.error(EVENTS.GRADE_POST_FAILED, {
      sessionId: session.sessionId, step: failure.step, status: failure.status,
    });
    throw failure;
  }
}
