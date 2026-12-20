/**
 * adminToken.ts
 *
 * Issues and verifies the admin app's tokens (HS256), kept apart from the student session
 * tokens in sessionToken.ts:
 *
 *   - signed with ADMIN_JWT_SECRET, which the student function does not hold, so a student
 *     function (or anyone holding only the student secret) can neither verify nor mint one;
 *   - carry the audience 'cap-admin' and the issuer 'cap', both checked on verify;
 *   - name a PERSON (their email) and nothing else about what they may do. Roles are not in the
 *     token: adminAuthMiddleware reads the account on every request, so removing a role or
 *     disabling an account takes effect at once instead of when the token expires.
 *
 * The payload keeps the shape of the student token (tempUserId carries the email) so the
 * services that read req.session for "who did this" keep working.
 */
import { SignJWT, jwtVerify } from 'jose';
import { requireSecret } from '../../config/secrets';
import type { SessionTokenPayload } from './sessionToken';

export const ADMIN_AUDIENCE = 'cap-admin';
export const ADMIN_ISSUER = 'cap';
export const ADMIN_ROLES = ['admin', 'instructor', 'researcher', 'author'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export type AdminTokenPayload = SessionTokenPayload & { email: string };
/** What the routes see in req.session: the token plus the roles read from the account just now. */
export type AdminSession = AdminTokenPayload & { roles: AdminRole[] };

const secret = () => new TextEncoder().encode(requireSecret('ADMIN_JWT_SECRET'));
const ttlHours = () => parseInt(process.env.ADMIN_SESSION_TTL_HOURS ?? process.env.SESSION_TTL_HOURS ?? '8', 10);

export async function issueAdminToken(email: string): Promise<string> {
  const payload: AdminTokenPayload = {
    sessionId: `admin_${email}`, tempUserId: email, moduleId: '', currentPhase: 0, email,
  };
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ADMIN_ISSUER)
    .setAudience(ADMIN_AUDIENCE)
    .setSubject(email)
    .setIssuedAt()
    .setExpirationTime(`${ttlHours()}h`)
    .sign(secret());
}

export async function verifyAdminToken(token: string): Promise<AdminTokenPayload> {
  const { payload } = await jwtVerify(token, secret(), {
    algorithms: ['HS256'],
    issuer: ADMIN_ISSUER,
    audience: ADMIN_AUDIENCE,
  });
  const email = (payload as { email?: unknown }).email;
  if (typeof email !== 'string' || !email || payload.sub !== email) {
    throw new Error('Admin token does not name a person.');
  }
  return payload as unknown as AdminTokenPayload;
}
