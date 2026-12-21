/**
 * launchVerification.ts — checks a Canvas LTI 1.3 launch before CAP trusts anything in it.
 * Work package 6, tasks A1 (verify the launch token) and A2 (real state and nonce);
 * decision note docs/decisions/2026-12-launch-verification.md.
 *
 * Login (GET or POST /lti/oidc/login): issueLoginState() makes a random nonce and a STATE that
 * carries it: a short-lived token signed by CAP. No table write and no cookie (the login happens
 * inside a Canvas frame, where browsers often block cookies). Canvas sends the state back with
 * the launch.
 *
 * Launch (POST /lti/launch): verifyLaunch() refuses unless ALL of these hold:
 *   - the state is one CAP issued, less than ten minutes ago;
 *   - the launch token is signed (RS256 only) by a key in the platform's published key set
 *     (LTI_PLATFORM_JWKS_URL);
 *   - iss equals LTI_PLATFORM_URL; aud contains LTI_CLIENT_ID (and when aud names several
 *     clients, azp is ours); exp, iat (at most ten minutes old) within a minute of clock allowance;
 *   - the token's nonce is the one in the state, and has not been used before (ltiNonceDb);
 *   - deployment_id equals LTI_DEPLOYMENT_ID;
 *   - it is an LtiResourceLinkRequest, version 1.3.0, with a resource link and a subject.
 * Instructure-hosted Canvas signs every school's launches with the same keys and issuer, so the
 * aud and deployment_id checks are what make a launch OURS.
 *
 * A refusal carries a reason (LaunchRefusal) that is safe to log: never the token, the state, the
 * nonce, the subject or any address.
 */
import { createHmac, randomBytes, randomUUID } from 'crypto';
import { SignJWT, jwtVerify, createRemoteJWKSet, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { requireSecret } from '../../config/secrets';
import { ltiNonceDb } from '../../db/ltiNonceDb';

export const STATE_TTL_SECONDS = 600;
const STATE_AUDIENCE    = 'cap-lti-state';
const CLOCK_TOLERANCE_S = 60;
const MAX_TOKEN_AGE     = '10m';
const MAX_ID_TOKEN_LEN  = 64 * 1024;
const MAX_STATE_LEN     = 2 * 1024;

const DEPLOYMENT_CLAIM    = 'https://purl.imsglobal.org/spec/lti/claim/deployment_id';
const MESSAGE_TYPE_CLAIM  = 'https://purl.imsglobal.org/spec/lti/claim/message_type';
const VERSION_CLAIM       = 'https://purl.imsglobal.org/spec/lti/claim/version';
const RESOURCE_LINK_CLAIM = 'https://purl.imsglobal.org/spec/lti/claim/resource_link';

export type LaunchRefusal =
  | 'NOT_CONFIGURED'     // a setting is missing on the server
  | 'BAD_REQUEST'        // no token or state, or an absurd size
  | 'STATE_INVALID'      // not a state CAP issued, or older than ten minutes
  | 'KEYS_UNAVAILABLE'   // the platform's key set could not be fetched
  | 'TOKEN_SIGNATURE'    // not signed by a platform key, or a disallowed algorithm
  | 'TOKEN_ISSUER'       // iss is not LTI_PLATFORM_URL
  | 'TOKEN_AUDIENCE'     // not addressed to our client
  | 'TOKEN_EXPIRED'      // expired, too old, or not yet valid
  | 'TOKEN_INVALID'      // malformed, or a required claim is missing
  | 'NONCE_MISMATCH'     // the token was not issued for this login
  | 'REPLAY'             // this launch was already used
  | 'DEPLOYMENT'         // another deployment of the tool
  | 'MESSAGE_TYPE'       // not a resource link launch
  | 'VERSION'            // not LTI 1.3.0
  | 'NO_SUBJECT';        // no user subject

export class LaunchRefused extends Error {
  constructor(readonly reason: LaunchRefusal) {
    super(`LTI launch refused: ${reason}`);
    this.name = 'LaunchRefused';
  }
}

export interface LaunchConfig { issuer: string; jwksUrl: string; clientId: string; deploymentId: string }

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The four settings, or null if any is missing or the key-set address is not https. */
export function launchConfig(env: NodeJS.ProcessEnv = process.env): LaunchConfig | null {
  const issuer       = env.LTI_PLATFORM_URL?.trim();
  const jwksUrl      = env.LTI_PLATFORM_JWKS_URL?.trim();
  const clientId     = env.LTI_CLIENT_ID?.trim();
  const deploymentId = env.LTI_DEPLOYMENT_ID?.trim();
  if (!issuer || !jwksUrl || !clientId || !deploymentId) return null;
  try {
    const u = new URL(jwksUrl);
    // https only; plain http is allowed for a key server on this machine (tests).
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname))) return null;
  } catch { return null; }
  return { issuer, jwksUrl, clientId, deploymentId };
}

// The state is signed with a key DERIVED from SESSION_JWT_SECRET, not the secret itself:
// session tokens are verified with the raw secret and no audience, so a state signed with it
// could otherwise be presented as a session token.
const stateKey = () =>
  createHmac('sha256', requireSecret('SESSION_JWT_SECRET')).update('cap-lti-state-v1').digest();

/** A fresh nonce, and the state that carries it, for one login. */
export async function issueLoginState(): Promise<{ state: string; nonce: string }> {
  const nonce = randomBytes(32).toString('base64url');
  const state = await new SignJWT({ nonce })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('cap').setAudience(STATE_AUDIENCE)
    .setJti(randomUUID()).setIssuedAt().setExpirationTime(`${STATE_TTL_SECONDS}s`)
    .sign(stateKey());
  return { state, nonce };
}

// One cached key set per address. jose refetches it when a token names a key it has not seen
// (key rotation), at most once every 30 seconds.
const keySets = new Map<string, JWTVerifyGetKey>();
function platformKeys(url: string): JWTVerifyGetKey {
  let keys = keySets.get(url);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(url), { timeoutDuration: 5000, cooldownDuration: 30_000 });
    keySets.set(url, keys);
  }
  return keys;
}
/** Tests only: forget cached key sets (a test may restart its key server). */
export function clearPlatformKeyCacheForTests(): void { keySets.clear(); }

function refusalFor(err: any): LaunchRefusal {
  const code: string = err?.code ?? '';
  if (code === 'ERR_JWT_EXPIRED') return 'TOKEN_EXPIRED';
  if (code === 'ERR_JWT_CLAIM_VALIDATION_FAILED') {
    if (err.claim === 'iss') return 'TOKEN_ISSUER';
    if (err.claim === 'aud') return 'TOKEN_AUDIENCE';
    if (err.claim === 'iat' || err.claim === 'nbf' || err.claim === 'exp') return 'TOKEN_EXPIRED';
    if (err.claim === 'sub') return 'NO_SUBJECT';
    return 'TOKEN_INVALID';
  }
  if (code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' || code === 'ERR_JWKS_NO_MATCHING_KEY'
      || code === 'ERR_JOSE_ALG_NOT_ALLOWED' || code === 'ERR_JWKS_MULTIPLE_MATCHING_KEYS') return 'TOKEN_SIGNATURE';
  if (code === 'ERR_JWS_INVALID' || code === 'ERR_JWT_INVALID' || code === 'ERR_JOSE_NOT_SUPPORTED') return 'TOKEN_INVALID';
  // Anything else happened while fetching the key set: a timeout, a refused connection,
  // a non-200 answer or a malformed key set.
  return 'KEYS_UNAVAILABLE';
}

/**
 * Verifies a launch and returns its claims, or throws LaunchRefused. Consumes the nonce, so the
 * same launch is accepted once only.
 */
export async function verifyLaunch(idToken: unknown, state: unknown): Promise<JWTPayload & Record<string, any>> {
  const cfg = launchConfig();
  if (!cfg) throw new LaunchRefused('NOT_CONFIGURED');
  if (typeof idToken !== 'string' || !idToken || idToken.length > MAX_ID_TOKEN_LEN
      || typeof state !== 'string' || !state || state.length > MAX_STATE_LEN) {
    throw new LaunchRefused('BAD_REQUEST');
  }

  let issued: JWTPayload;
  try {
    issued = (await jwtVerify(state, stateKey(), {
      algorithms: ['HS256'], issuer: 'cap', audience: STATE_AUDIENCE, requiredClaims: ['exp', 'nonce'],
    })).payload;
  } catch { throw new LaunchRefused('STATE_INVALID'); }
  if (typeof issued.nonce !== 'string' || !issued.nonce) throw new LaunchRefused('STATE_INVALID');

  let claims: JWTPayload & Record<string, any>;
  try {
    claims = (await jwtVerify(idToken, platformKeys(cfg.jwksUrl), {
      algorithms: ['RS256'], issuer: cfg.issuer, audience: cfg.clientId,
      clockTolerance: CLOCK_TOLERANCE_S, maxTokenAge: MAX_TOKEN_AGE,
      requiredClaims: ['exp', 'iat', 'nonce'],
    })).payload as JWTPayload & Record<string, any>;
  } catch (err) { throw new LaunchRefused(refusalFor(err)); }

  if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== cfg.clientId) throw new LaunchRefused('TOKEN_AUDIENCE');
  if (claims.nonce !== issued.nonce) throw new LaunchRefused('NONCE_MISMATCH');
  if (claims[DEPLOYMENT_CLAIM] !== cfg.deploymentId) throw new LaunchRefused('DEPLOYMENT');
  if (claims[MESSAGE_TYPE_CLAIM] !== 'LtiResourceLinkRequest') throw new LaunchRefused('MESSAGE_TYPE');
  if (claims[VERSION_CLAIM] !== '1.3.0') throw new LaunchRefused('VERSION');
  const link = claims[RESOURCE_LINK_CLAIM];
  if (typeof link !== 'object' || link === null || typeof link.id !== 'string' || !link.id) throw new LaunchRefused('TOKEN_INVALID');
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new LaunchRefused('NO_SUBJECT');

  // Last, so a launch refused for another reason does not use up its nonce. The row only has to
  // outlive the state that carried the nonce; keep it an hour past that.
  const keepUntil = (typeof issued.exp === 'number' ? issued.exp : Math.floor(Date.now() / 1000) + STATE_TTL_SECONDS) + 3600;
  if (!(await ltiNonceDb.consume(issued.nonce, keepUntil))) throw new LaunchRefused('REPLAY');
  return claims;
}
