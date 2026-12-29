/**
 * launchCode.ts — one-time codes instead of session tokens in the address (work package 6, A3;
 * pre-launch review list row 3).
 *
 * Addresses end up in browser history, in the Canvas frame's address and in logs, so the session
 * token never goes in one. Instead:
 *   - A verified launch redirects to /landing?code=<code>. The landing page (or /launch, when not
 *     in a frame) posts the code to POST /launch-code/exchange and gets the session token back,
 *     which the student app holds in memory only.
 *   - The landing page's "open in a new tab" button asks POST /session/launch-code (with its own
 *     token) for a fresh code, and opens /launch?code=<code> in the new tab.
 *
 * A code is 32 random bytes, stored only as its SHA-256 hash, works once, and expires after
 * LAUNCH_CODE_TTL_SECONDS (default 120). What it holds is the session token's claims; the
 * exchange signs a new token from them, so no token is ever stored.
 */
import crypto from 'crypto';
import type { Request, Response } from 'express';
import { EVENTS } from '@cap/shared';
import { launchCodeDb } from '../../db/launchCodeDb';
import { logger } from '../eventLogger';
import { issueSessionToken, verifySessionToken, type SessionTokenPayload } from './sessionToken';

const ttlSeconds = () => {
  const n = parseInt(process.env.LAUNCH_CODE_TTL_SECONDS ?? '120', 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 600) : 120;
};

const hashCode = (code: string) => crypto.createHash('sha256').update(code).digest('hex');

/** Only the claims a session token is made of; never iat, exp or anything else the JWT carried. */
function claimsOf(p: SessionTokenPayload): SessionTokenPayload {
  return {
    sessionId:    p.sessionId,
    tempUserId:   p.tempUserId,
    moduleId:     p.moduleId,
    currentPhase: p.currentPhase,
    ...(p.canvasUuid ? { canvasUuid: p.canvasUuid } : {}),
    ...(p.testMode === true ? { testMode: true } : {}),
  };
}

/** A new code for these session claims. */
export async function issueLaunchCode(claims: SessionTokenPayload): Promise<string> {
  const code = crypto.randomBytes(32).toString('base64url');
  await launchCodeDb.put({
    codeHash:  hashCode(code),
    claims:    claimsOf(claims),
    createdAt: new Date().toISOString(),
    ttl:       Math.floor(Date.now() / 1000) + ttlSeconds(),
  });
  return code;
}

/** A new code for a session token CAP has just issued (the launch redirect). */
export async function issueLaunchCodeForToken(sessionToken: string): Promise<string> {
  return issueLaunchCode(await verifySessionToken(sessionToken));
}

/** The session token for a code, or null if the code is unknown, used or expired. */
export async function exchangeLaunchCode(code: unknown): Promise<string | null> {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(code)) return null;
  const row = await launchCodeDb.take(hashCode(code));
  if (!row || row.ttl * 1000 < Date.now()) return null;
  return issueSessionToken(claimsOf(row.claims));
}

// ── Routes ───────────────────────────────────────────────────────────────────

/** POST /launch-code/exchange { code } → { sessionToken }. Public: the code is the credential. */
export async function exchangeLaunchCodeRoute(req: Request, res: Response): Promise<void> {
  const sessionToken = await exchangeLaunchCode(req.body?.code);
  if (!sessionToken) {
    // Never the code itself.
    logger.info(EVENTS.LAUNCH_CODE_REFUSED, {});
    res.status(400).json({ error: { code: 'CODE_INVALID', message: 'This link has expired or was already used. Open the activity from Canvas again.' } });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json({ sessionToken });
}

/** POST /session/launch-code → { code }, for the caller's own session (the new-tab button). */
export async function newLaunchCodeRoute(req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ code: await issueLaunchCode(req.session!) });
}
