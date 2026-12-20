/**
 * accountService.ts — who may use the admin app, and what they may do there.
 *
 * One account per person (their email), with one or more of four roles: admin, instructor,
 * researcher, author. Roles are not implied by one another: `admin` runs the platform (settings,
 * SAP account pool, audit log, IRB settings, grade retry, accounts) and does NOT, by itself, read
 * student transcripts, research data or author content. A person who needs those holds those roles.
 *
 * Sign-in is a six-digit code sent to the person's mailbox. The code is valid for ten minutes,
 * can be used once, and is cleared after five wrong tries. Only a keyed hash of it is stored. The
 * answer to "send me a code" is the same whether or not the address has an account.
 *
 * Every change to an account, and every sign-in, writes an audit event naming the person.
 */
import crypto from 'crypto';
import type { Request, Response } from 'express';
import { adminUserDb, type AdminUser } from '../../db/adminUserDb';
import { ADMIN_ROLES, type AdminRole, issueAdminToken } from '../identity/adminToken';
import { requireSecret } from '../../config/secrets';
import { getMailer, type Mailer } from '../email/mailer';
import { logger } from '../eventLogger';
import { EVENTS } from '@cap/shared';

export const CODE_TTL_MS    = 10 * 60_000;
export const CODE_RESEND_MS = 60_000;
export const CODE_MAX_TRIES = 5;

const CODE_FIELDS = ['codeHash', 'codeExpiresAt', 'codeSentAt', 'codeAttempts'] as const;

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]+$/.test(email) ? email : null;
}

/** A non-empty list of known roles, without repeats, or null. */
export function parseRoles(value: unknown): AdminRole[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (!value.every(r => typeof r === 'string' && (ADMIN_ROLES as readonly string[]).includes(r))) return null;
  return ADMIN_ROLES.filter(r => value.includes(r));      // canonical order, deduplicated
}

const hashCode = (email: string, code: string) =>
  crypto.createHmac('sha256', requireSecret('ADMIN_JWT_SECRET')).update(`admin-code:${email}:${code}`).digest('hex');

const sameHash = (a: string, b: string) => {
  const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// ── Sign-in ──────────────────────────────────────────────────────────────────

/**
 * Send a sign-in code if the address has an active account. Returns nothing the caller could use
 * to tell whether it did: callers answer identically either way.
 */
export async function requestSignInCode(rawEmail: unknown, mailer: Mailer = getMailer(), now = Date.now()): Promise<void> {
  const email = normalizeEmail(rawEmail);
  const user = email ? await adminUserDb.get(email) : null;
  if (!email || !user || !user.active) {
    logger.warn(EVENTS.ADMIN_SIGNIN_FAILED, { account: 'unknown', reason: 'no-account', step: 'request' });
    return;
  }
  if (user.codeSentAt && now - user.codeSentAt < CODE_RESEND_MS) {
    logger.warn(EVENTS.ADMIN_CODE_THROTTLED, { account: email });
    return;
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await adminUserDb.update(email, {
    set: { codeHash: hashCode(email, code), codeExpiresAt: now + CODE_TTL_MS, codeSentAt: now, codeAttempts: 0 },
  });
  try {
    await mailer.send({
      to: email,
      subject: 'Your CAP sign-in code',
      text: `Your CAP admin sign-in code is ${code}.\n\nIt works once and expires in ${CODE_TTL_MS / 60_000} minutes. ` +
            `If you did not ask for it, ignore this message; no one can sign in without it.\n`,
    });
    logger.info(EVENTS.ADMIN_CODE_SENT, { account: email });
  } catch (err: any) {
    // The code never reached the person, so it must not stay valid.
    await adminUserDb.update(email, { remove: [...CODE_FIELDS] });
    logger.error(EVENTS.ADMIN_MAIL_FAILED, { account: email, error: String(err?.name ?? err) });
  }
}

export type VerifyResult = { token: string; user: AdminUser } | null;

export async function verifySignInCode(rawEmail: unknown, rawCode: unknown, now = Date.now()): Promise<VerifyResult> {
  const email = normalizeEmail(rawEmail);
  const code = typeof rawCode === 'string' ? rawCode.replace(/\s+/g, '') : '';
  const user = email ? await adminUserDb.get(email) : null;
  const fail = (reason: string) => {
    logger.warn(EVENTS.ADMIN_SIGNIN_FAILED, { account: user ? email : 'unknown', reason, step: 'verify' });
    return null;
  };
  if (!email || !user) return fail('no-account');
  if (!user.active) return fail('inactive');
  if (!user.codeHash || !user.codeExpiresAt) return fail('no-code');
  if (now > user.codeExpiresAt) {
    await adminUserDb.update(email, { remove: [...CODE_FIELDS] });
    return fail('expired');
  }
  if ((user.codeAttempts ?? 0) >= CODE_MAX_TRIES) return fail('too-many-tries');

  if (!/^\d{6}$/.test(code) || !sameHash(user.codeHash, hashCode(email, code))) {
    const after = await adminUserDb.update(email, { add: { codeAttempts: 1 }, onlyIf: { codeHash: user.codeHash } });
    if (after && (after.codeAttempts ?? 0) >= CODE_MAX_TRIES) await adminUserDb.update(email, { remove: [...CODE_FIELDS] });
    return fail('wrong-code');
  }
  // Spend it: only the request that still sees this exact hash wins, so a code works once.
  const spent = await adminUserDb.update(email, {
    remove: [...CODE_FIELDS], set: { lastSignInAt: new Date(now).toISOString() }, onlyIf: { codeHash: user.codeHash },
  });
  if (!spent) return fail('already-used');
  logger.info(EVENTS.ADMIN_SIGNIN_OK, { account: email, roles: spent.roles });
  return { token: await issueAdminToken(email), user: spent };
}

// ── Accounts ─────────────────────────────────────────────────────────────────

export interface PublicAccount {
  email: string; roles: AdminRole[]; active: boolean;
  createdAt: string; createdBy: string; updatedAt?: string; updatedBy?: string; lastSignInAt?: string;
}

/** The fields a route may return. Code fields are never among them. */
export function toPublic(u: AdminUser): PublicAccount {
  return {
    email: u.email, roles: u.roles, active: u.active, createdAt: u.createdAt, createdBy: u.createdBy,
    updatedAt: u.updatedAt, updatedBy: u.updatedBy, lastSignInAt: u.lastSignInAt,
  };
}

const bad = (res: Response, status: number, code: string, message: string) =>
  void res.status(status).json({ error: { code, message } });

const actor = (req: Request) => (req.session as any)?.email as string;

export async function listAccountsHandler(_req: Request, res: Response): Promise<void> {
  const users = (await adminUserDb.list()).sort((a, b) => a.email.localeCompare(b.email));
  res.json({ accounts: users.map(toPublic) });
}

export async function createAccountHandler(req: Request, res: Response): Promise<void> {
  const email = normalizeEmail(req.body?.email);
  const roles = parseRoles(req.body?.roles);
  if (!email) return bad(res, 400, 'BAD_REQUEST', 'A valid email address is required.');
  if (!roles) return bad(res, 400, 'BAD_REQUEST', `Choose at least one role: ${ADMIN_ROLES.join(', ')}.`);
  const user: AdminUser = { email, roles, active: true, createdAt: new Date().toISOString(), createdBy: actor(req) };
  if (!(await adminUserDb.create(user))) return bad(res, 409, 'ACCOUNT_EXISTS', 'That address already has an account.');
  logger.info(EVENTS.ADMIN_ACCOUNT_CREATED, { account: email, roles, by: actor(req) });
  res.status(201).json({ account: toPublic(user) });
}

export async function updateAccountHandler(req: Request, res: Response): Promise<void> {
  const email = normalizeEmail(req.params.email);
  if (!email) return bad(res, 400, 'BAD_REQUEST', 'A valid email address is required.');
  const target = await adminUserDb.get(email);
  if (!target) return bad(res, 404, 'NOT_FOUND', 'No account for that address.');

  const set: Partial<AdminUser> = {};
  if (req.body?.roles !== undefined) {
    const roles = parseRoles(req.body.roles);
    if (!roles) return bad(res, 400, 'BAD_REQUEST', `Choose at least one role: ${ADMIN_ROLES.join(', ')}.`);
    set.roles = roles;
  }
  if (req.body?.active !== undefined) {
    if (typeof req.body.active !== 'boolean') return bad(res, 400, 'BAD_REQUEST', '"active" must be true or false.');
    set.active = req.body.active;
  }
  if (!Object.keys(set).length) return bad(res, 400, 'BAD_REQUEST', 'Nothing to change.');

  // Someone must always be able to sign in and manage accounts. (Two admins changing the last two
  // admin accounts at the same instant could still race past this; at this team size that is
  // recoverable by adding an admin directly in the table, and not worth a transaction.)
  const wasAdmin  = target.active && target.roles.includes('admin');
  const stillAdmin = (set.active ?? target.active) && (set.roles ?? target.roles).includes('admin');
  if (wasAdmin && !stillAdmin) {
    const admins = (await adminUserDb.list()).filter(u => u.active && u.roles.includes('admin'));
    if (admins.length <= 1) {
      logger.warn(EVENTS.ADMIN_ACCOUNT_REFUSED, { account: email, reason: 'last-admin', by: actor(req) });
      return bad(res, 409, 'LAST_ADMIN', 'This is the last active admin. Make another account an admin first.');
    }
  }

  const updated = await adminUserDb.update(email, {
    set: { ...set, updatedAt: new Date().toISOString(), updatedBy: actor(req) },
    // Disabling someone also cancels any code they have pending.
    ...(set.active === false ? { remove: [...CODE_FIELDS] } : {}),
  });
  if (!updated) return bad(res, 404, 'NOT_FOUND', 'No account for that address.');
  logger.info(EVENTS.ADMIN_ACCOUNT_CHANGED, {
    account: email, by: actor(req),
    rolesBefore: target.roles, rolesAfter: updated.roles, activeBefore: target.active, activeAfter: updated.active,
  });
  res.json({ account: toPublic(updated) });
}
