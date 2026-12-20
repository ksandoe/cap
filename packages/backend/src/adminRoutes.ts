/**
 * adminRoutes.ts — what the ADMIN function mounts: /admin/* only. The login is public; every
 * other route checks the admin token (a different secret and audience from the student token).
 */
import type express from 'express';
import { adminRouter } from './routes/admin';

export function mountAdminRoutes(app: express.Express): void {
  app.use('/admin', adminRouter);
}
