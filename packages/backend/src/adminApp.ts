/** The admin function's app: /admin/* and the admin app. */
import { buildApp } from './appBuilder';
import { mountAdminRoutes } from './adminRoutes';

export const app = buildApp('admin', { admin: mountAdminRoutes });
