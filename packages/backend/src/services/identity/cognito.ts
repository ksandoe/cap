/**
 * cognito.ts — checks the ID token Amazon Cognito gives a person who has signed in.
 *
 * Cognito proves WHO the person is (it holds their sign-in: whatever the user pool requires, such as a
 * password and a second factor or an emailed code). It does not decide what they may do: that is
 * the person's account in cap-admin-users (accountService.ts). A person with a Cognito sign-in and
 * no account gets nothing.
 *
 * A token is accepted only if ALL of these hold:
 *   - signed with RS256 by a key in THIS user pool's published key set (never HS256, never "none":
 *     the algorithm list is fixed, so a forged token cannot name a weaker one);
 *   - issued by this pool (issuer) for this app client (audience);
 *   - an ID token (token_use "id"), not an access or refresh token;
 *   - not expired;
 *   - its email is marked verified by Cognito.
 *
 * Settings (none is a secret; they are set on the admin function):
 *   COGNITO_USER_POOL_ID   e.g. us-east-1_AbCdEfGhI  (the region is the part before the underscore)
 *   COGNITO_CLIENT_ID      the app client (a public client: no client secret, authorization code + PKCE)
 *   COGNITO_DOMAIN         the sign-in domain, https://..., a Cognito prefix domain or a custom one
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface CognitoConfig { region: string; poolId: string; clientId: string; domain: string }

const POOL_ID = /^([a-z]{2}(?:-[a-z]+)+-\d)_[A-Za-z0-9]+$/;

/** The settings, or null if any is missing or malformed (sign-in then answers 503). */
export function cognitoConfig(env: NodeJS.ProcessEnv = process.env): CognitoConfig | null {
  const poolId   = env.COGNITO_USER_POOL_ID?.trim();
  const clientId = env.COGNITO_CLIENT_ID?.trim();
  const domain   = env.COGNITO_DOMAIN?.trim().replace(/\/+$/, '');
  const region   = poolId ? POOL_ID.exec(poolId)?.[1] : undefined;
  if (!poolId || !clientId || !domain || !region || !/^https:\/\/[^\s/]+$/.test(domain)) return null;
  return { region, poolId, clientId, domain };
}

export const issuerOf = (c: CognitoConfig) => `https://cognito-idp.${c.region}.amazonaws.com/${c.poolId}`;

const remote = new Map<string, JWTVerifyGetKey>();
let override: JWTVerifyGetKey | null = null;
/** Tests supply their own keys instead of fetching the pool's. Pass null to go back. */
export function setKeyResolverForTests(fn: JWTVerifyGetKey | null): void { override = fn; }

function keysFor(c: CognitoConfig): JWTVerifyGetKey {
  if (override) return override;
  const issuer = issuerOf(c);
  let keys = remote.get(issuer);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`), { timeoutDuration: 5000, cooldownDuration: 30_000 });
    remote.set(issuer, keys);
  }
  return keys;
}

export interface CognitoIdentity { email: string; sub: string }

/** Throws unless the token passes every check above. Returns the person's email as Cognito states it. */
export async function verifyCognitoIdToken(token: string, c: CognitoConfig): Promise<CognitoIdentity> {
  const { payload } = await jwtVerify(token, keysFor(c), {
    algorithms: ['RS256'],
    issuer: issuerOf(c),
    audience: c.clientId,
  });
  if (payload.token_use !== 'id') throw new Error('Not an ID token.');
  if (payload.email_verified !== true) throw new Error('The email address is not verified.');
  if (typeof payload.email !== 'string' || !payload.email || typeof payload.sub !== 'string') throw new Error('The token names no email address.');
  return { email: payload.email, sub: payload.sub };
}
