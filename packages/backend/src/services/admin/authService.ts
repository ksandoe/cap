/**
 * authService.ts — the admin app's sign-in routes (public within /admin) and "who am I".
 *
 *   GET  /admin/auth/config   → how the app signs in: { mode: 'cognito', domain, clientId } (the page
 *                               sends the person to Cognito), { mode: 'dev' } (local development
 *                               only), or { mode: 'unconfigured' }. Nothing here is secret.
 *   POST /admin/auth/cognito  { idToken }  → { token, email, roles }. The Cognito ID token is
 *                               verified (signature, pool, app client, ID token, verified email);
 *                               the person's account then decides: none → 403 NO_ACCOUNT,
 *                               disabled → 403 ACCOUNT_INACTIVE.
 *   POST /admin/auth/dev      { email }    → the same, for local development ONLY (404 anywhere else).
 *   GET  /admin/me            → { email, roles } for the signed-in person
 *
 * Roles and rules are in accountService.ts and docs/decisions/2026-12-admin-roles.md.
 */
import type { Request, Response } from 'express';
import { cognitoConfig, verifyCognitoIdToken } from '../identity/cognito';
import { isLocalDevelopment } from '../../config/secrets';
import { signInAs, type SignInResult } from './accountService';
import { logger } from '../eventLogger';
import { EVENTS } from '@cap/shared';

const NO_ACCOUNT_MESSAGE = 'You signed in, but this address has no CAP admin account. Ask an admin to add it.';
const INACTIVE_MESSAGE   = 'This CAP admin account is disabled. Ask an admin.';

function answer(res: Response, r: SignInResult): void {
  if (r.ok) {
    res.json({ token: r.token, email: r.user.email, roles: r.user.roles });
    return;
  }
  const inactive = r.code === 'ACCOUNT_INACTIVE';
  res.status(403).json({ error: { code: r.code, message: inactive ? INACTIVE_MESSAGE : NO_ACCOUNT_MESSAGE } });
}

export function handleAuthConfig(_req: Request, res: Response): void {
  const c = cognitoConfig();
  if (c) res.json({ mode: 'cognito', domain: c.domain, clientId: c.clientId });
  else if (isLocalDevelopment()) res.json({ mode: 'dev' });
  else res.json({ mode: 'unconfigured' });
}

export async function handleCognitoSignIn(req: Request, res: Response): Promise<void> {
  const c = cognitoConfig();
  if (!c) {
    logger.error(EVENTS.ADMIN_SIGNIN_NOT_CONFIGURED, { hint: 'set COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID and COGNITO_DOMAIN on the admin function' });
    res.status(503).json({ error: { code: 'ADMIN_NOT_CONFIGURED', message: 'Admin sign-in is not set up on this server.' } });
    return;
  }
  const idToken = req.body?.idToken;
  let email: string;
  try {
    if (typeof idToken !== 'string' || idToken.length > 8192) throw new Error('no token');
    email = (await verifyCognitoIdToken(idToken, c)).email;
  } catch {
    logger.warn(EVENTS.ADMIN_SIGNIN_FAILED, { account: 'unknown', reason: 'invalid-token' });
    res.status(401).json({ error: { code: 'INVALID_SIGN_IN', message: 'That sign-in could not be verified. Try again.' } });
    return;
  }
  answer(res, await signInAs(email));
}

export async function handleDevSignIn(req: Request, res: Response): Promise<void> {
  if (!isLocalDevelopment()) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
    return;
  }
  answer(res, await signInAs(req.body?.email));
}

export function handleMe(req: Request, res: Response): void {
  const s = req.session as any;
  res.json({ email: s.email, roles: s.roles });
}
