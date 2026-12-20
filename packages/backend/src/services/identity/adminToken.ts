/**
 * adminToken.ts
 *
 * Issues and verifies the admin app's tokens (HS256), kept apart from the student session
 * tokens in sessionToken.ts:
 *
 *   - signed with ADMIN_JWT_SECRET, which the student function does not hold, so a student
 *     function (or anyone holding only the student secret) can neither verify nor mint one;
 *   - carry the audience 'cap-admin' and the issuer 'cap', both checked on verify;
 *   - must carry a role. A token without one is refused, whatever its signature.
 *
 * The payload keeps the shape of the student token so the instructor, researcher and admin
 * services that read req.session keep working.
 */
import { SignJWT, jwtVerify } from 'jose';
import { requireSecret } from '../../config/secrets';
import type { SessionTokenPayload } from './sessionToken';

export const ADMIN_AUDIENCE = 'cap-admin';
export const ADMIN_ISSUER = 'cap';
export const ADMIN_ROLES = ['author', 'instructor', 'researcher', 'admin'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export type AdminTokenPayload = SessionTokenPayload & { role: AdminRole };

const secret = () => new TextEncoder().encode(requireSecret('ADMIN_JWT_SECRET'));
const ttlHours = () => parseInt(process.env.ADMIN_SESSION_TTL_HOURS ?? process.env.SESSION_TTL_HOURS ?? '8', 10);

export async function issueAdminToken(payload: AdminTokenPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ADMIN_ISSUER)
    .setAudience(ADMIN_AUDIENCE)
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
  const role = (payload as { role?: unknown }).role;
  if (typeof role !== 'string' || !(ADMIN_ROLES as readonly string[]).includes(role)) {
    throw new Error('Admin token has no valid role.');
  }
  return payload as unknown as AdminTokenPayload;
}
