import { Request, Response, NextFunction } from 'express';
import { verifyAdminToken, type AdminSession } from '../services/identity/adminToken';
import { adminUserDb } from '../db/adminUserDb';

/**
 * Validates the admin token on every protected admin route, then reads the person's account and
 * attaches the token payload plus their CURRENT roles to req.session. Roles come from the account,
 * never from the token, so removing a role or disabling an account works on the next request.
 * A student session token never passes: it is signed with a different secret and has no admin
 * audience.
 */
export async function adminAuthMiddleware(
  req: Request, res: Response, next: NextFunction
): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: { code: 'NO_TOKEN', message: 'Missing admin token.' } });
    return;
  }
  let payload;
  try {
    payload = await verifyAdminToken(header.slice(7));
  } catch {
    res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Admin token invalid or expired.' } });
    return;
  }
  try {
    const user = await adminUserDb.get(payload.email);
    if (!user || !user.active) {
      res.status(401).json({ error: { code: 'ACCOUNT_INACTIVE', message: 'This account is not active.' } });
      return;
    }
    req.session = { ...payload, roles: user.roles } as AdminSession;
    next();
  } catch (err) {
    next(err);      // a table problem is a server error, not a sign-in failure
  }
}
