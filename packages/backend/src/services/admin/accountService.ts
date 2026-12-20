/**
 * accountService.ts — who may use the admin app, and what they may do there.
 *
 * One account per person (their email), with one or more of four roles: admin, instructor,
 * researcher, author. Roles are not implied by one another: `admin` runs the platform (settings,
 * SAP account pool, audit log, IRB settings, grade retry, accounts) and does NOT, by itself, read
 * student transcripts, research data or author content. A person who needs those holds those roles.
 *
 * Who a person IS comes from Amazon Cognito (services/identity/cognito.ts): they sign in on
 * Cognito's page and we check the token it gives them. This file turns a verified email into a CAP
 * session IF that email has an active account. A Cognito sign-in with no account gets nothing.
 *
 * Every sign-in, and every change to an account, writes an audit event naming the person.
 */
import type { Request, Response } from 'express';
import { adminUserDb, type AdminUser } from '../../db/adminUserDb';
import { ADMIN_ROLES, type AdminRole, issueAdminToken } from '../identity/adminToken';
import { logger } from '../eventLogger';
import { EVENTS } from '@cap/shared';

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

// ── Sign-in ──────────────────────────────────────────────────────────────────

export type SignInResult =
  | { ok: true; token: string; user: AdminUser }
  | { ok: false; code: 'NO_ACCOUNT' | 'ACCOUNT_INACTIVE' };

/**
 * Start a CAP session for an email that has ALREADY been proven (by Cognito, or by the
 * local-development sign-in). The account decides: none, or disabled, means no session.
 */
export async function signInAs(rawEmail: unknown, now = Date.now()): Promise<SignInResult> {
  const email = normalizeEmail(rawEmail);
  const user = email ? await adminUserDb.get(email) : null;
  if (!email || !user) {
    logger.warn(EVENTS.ADMIN_SIGNIN_FAILED, { account: 'unknown', reason: 'no-account' });
    return { ok: false, code: 'NO_ACCOUNT' };
  }
  if (!user.active) {
    logger.warn(EVENTS.ADMIN_SIGNIN_FAILED, { account: email, reason: 'inactive' });
    return { ok: false, code: 'ACCOUNT_INACTIVE' };
  }
  const updated = await adminUserDb.update(email, { set: { lastSignInAt: new Date(now).toISOString() } });
  logger.info(EVENTS.ADMIN_SIGNIN_OK, { account: email, roles: user.roles });
  return { ok: true, token: await issueAdminToken(email), user: updated ?? user };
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
  });
  if (!updated) return bad(res, 404, 'NOT_FOUND', 'No account for that address.');
  logger.info(EVENTS.ADMIN_ACCOUNT_CHANGED, {
    account: email, by: actor(req),
    rolesBefore: target.roles, rolesAfter: updated.roles, activeBefore: target.active, activeAfter: updated.active,
  });
  res.json({ account: toPublic(updated) });
}
