import { Request, Response, NextFunction } from 'express';
import { verifyAdminToken } from '../services/identity/adminToken';

/**
 * Validates the admin token on every protected admin route and attaches the decoded payload
 * to req.session (the shape the admin services already read). A student session token never
 * passes: it is signed with a different secret and has no admin audience.
 */
export async function adminAuthMiddleware(
  req: Request, res: Response, next: NextFunction
): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: { code: 'NO_TOKEN', message: 'Missing admin token.' } });
    return;
  }
  try {
    req.session = await verifyAdminToken(header.slice(7));
    next();
  } catch {
    res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Admin token invalid or expired.' } });
  }
}
