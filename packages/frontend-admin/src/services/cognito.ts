/**
 * cognito.ts — the browser's side of signing in with Amazon Cognito's hosted page.
 *
 * Authorization code + PKCE, public client (no secret anywhere in the browser):
 *   1. startSignIn(): make a random verifier and state, keep them in sessionStorage, and send the
 *      person to `<domain>/oauth2/authorize` with the challenge (the SHA-256 of the verifier).
 *   2. Cognito signs the person in (its page, its codes/passwords/MFA) and sends them back to
 *      /auth/callback?code=…&state=….
 *   3. finishSignIn(): check the state is the one we made, swap the code for tokens at
 *      `<domain>/oauth2/token` (this needs the verifier, so a stolen code alone is useless), and
 *      return the ID token. The page hands that to CAP's server, which verifies it itself and
 *      decides, from the person's account, what they may do. The browser's opinion of the token
 *      is never trusted.
 * The tokens are not kept: the ID token is used once and dropped.
 */
import { API_BASE } from './api';

export type AuthConfig =
  | { mode: 'cognito'; domain: string; clientId: string }
  | { mode: 'dev' }
  | { mode: 'unconfigured' };

const VERIFIER_KEY = 'cap-admin-pkce-verifier';
const STATE_KEY    = 'cap-admin-pkce-state';

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomString = (n = 48) => b64url(crypto.getRandomValues(new Uint8Array(n)));

/** The PKCE challenge for a verifier (RFC 7636 §4.2, method S256). */
export async function challengeFor(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

/** Where Cognito sends the person back to. Must be registered on the app client, exactly. */
export const redirectUri = (origin = window.location.origin, base = import.meta.env.BASE_URL) =>
  `${origin}${base}auth/callback`;

export function authorizeUrl(c: { domain: string; clientId: string }, redirect: string, state: string, challenge: string): string {
  const q = new URLSearchParams({
    response_type: 'code', client_id: c.clientId, redirect_uri: redirect, scope: 'openid email',
    state, code_challenge_method: 'S256', code_challenge: challenge,
  });
  return `${c.domain}/oauth2/authorize?${q}`;
}

export function logoutUrl(c: { domain: string; clientId: string }, signedOutUri: string): string {
  return `${c.domain}/logout?${new URLSearchParams({ client_id: c.clientId, logout_uri: signedOutUri })}`;
}

export async function fetchAuthConfig(): Promise<AuthConfig> {
  const r = await fetch(`${API_BASE}/admin/auth/config`);
  if (!r.ok) throw new Error('Could not reach the server.');
  return await r.json() as AuthConfig;
}

export async function startSignIn(c: { domain: string; clientId: string }): Promise<void> {
  const verifier = randomString(), state = randomString(16);
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(STATE_KEY, state);
  window.location.assign(authorizeUrl(c, redirectUri(), state, await challengeFor(verifier)));
}

/** Completes the round trip. Returns the ID token; throws with a message fit to show the person. */
export async function finishSignIn(c: { domain: string; clientId: string }, search: string): Promise<string> {
  const q = new URLSearchParams(search);
  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  const state    = sessionStorage.getItem(STATE_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);                      // each attempt is used once
  sessionStorage.removeItem(STATE_KEY);
  if (q.get('error')) throw new Error('Sign-in was cancelled or refused. Try again.');
  const code = q.get('code');
  if (!code || !verifier || !state || q.get('state') !== state) throw new Error('That sign-in did not start here, or has expired. Try again.');
  const resp = await fetch(`${c.domain}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: c.clientId, code, redirect_uri: redirectUri(), code_verifier: verifier,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || typeof data.id_token !== 'string') throw new Error('Sign-in could not be completed. Try again.');
  return data.id_token;
}

/** Ends the person's Cognito sign-in too, so the next "Sign in" asks again (shared computers). */
export async function signOutEverywhere(): Promise<string> {
  const here = `${window.location.origin}${import.meta.env.BASE_URL}login`;
  try {
    const c = await fetchAuthConfig();
    if (c.mode === 'cognito') return logoutUrl(c, here);
  } catch { /* fall through to the local page */ }
  return here;
}
