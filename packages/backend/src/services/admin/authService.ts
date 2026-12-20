/**
 * authService.ts — the admin app's sign-in routes (public within /admin) and "who am I".
 *
 *   POST /admin/auth/request-code  { email }        → always 200 "if that address has an account,
 *                                                     a code was sent" (503 only if sign-in
 *                                                     email is not set up on this function)
 *   POST /admin/auth/verify-code   { email, code }  → { token, email, roles } or 401
 *   GET  /admin/me                                  → { email, roles } for the signed-in person
 *
 * Sign-in logic and its rules are in accountService.ts. There is no shared passkey any more.
 */
import type { Request, Response } from 'express';
import { getMailer } from '../email/mailer';
import { requestSignInCode, verifySignInCode } from './accountService';
import { logger } from '../eventLogger';
import { EVENTS } from '@cap/shared';

export async function handleRequestCode(req: Request, res: Response): Promise<void> {
  if (!getMailer().configured()) {
    // Independent of the address, so it says nothing about who has an account.
    logger.error(EVENTS.ADMIN_SIGNIN_NOT_CONFIGURED, { hint: 'set EMAIL_FROM (and a verified SES identity) on the admin function' });
    res.status(503).json({ error: { code: 'ADMIN_NOT_CONFIGURED', message: 'Admin sign-in is not set up on this server.' } });
    return;
  }
  await requestSignInCode(req.body?.email);
  res.json({ ok: true, message: 'If that address has an account, a sign-in code is on its way. It expires in 10 minutes.' });
}

export async function handleVerifyCode(req: Request, res: Response): Promise<void> {
  const result = await verifySignInCode(req.body?.email, req.body?.code);
  if (!result) {
    res.status(401).json({ error: { code: 'INVALID_CODE', message: 'That code is not valid or has expired. Ask for a new one.' } });
    return;
  }
  res.json({ token: result.token, email: result.user.email, roles: result.user.roles });
}

export function handleMe(req: Request, res: Response): void {
  const s = req.session as any;
  res.json({ email: s.email, roles: s.roles });
}
