/**
 * requireRole.ts — Role-based access control middleware for admin routes.
 *
 * Reads the person's roles as adminAuthMiddleware set them from their account (req.session.roles)
 * and lets the request through if they hold ANY of the roles listed. Roles are separate: none
 * implies another, so a route that admins may use lists 'admin' itself.
 */
import { Request, Response, NextFunction } from 'express';
import type { AdminRole } from '../services/identity/adminToken';

export function requireRole(allowed: AdminRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const roles = (req.session as any)?.roles as AdminRole[] | undefined;
    if (!Array.isArray(roles) || !roles.some(r => allowed.includes(r))) {
      res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Insufficient role.' } });
      return;
    }
    next();
  };
}
