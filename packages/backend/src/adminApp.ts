/** The admin function's app: /admin/* and the admin app. */
import { buildApp } from './appBuilder';
import { mountAdminRoutes } from './adminRoutes';
import { cognitoConfig } from './services/identity/cognito';
import { isLocalDevelopment } from './config/secrets';

// Nobody can sign in without Cognito. Say so at start-up, in the logs, not at the first sign-in.
if (!cognitoConfig() && !isLocalDevelopment()) {
  console.warn('[admin] Sign-in is not configured: set COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID and COGNITO_DOMAIN (infra/lambda.md). Nobody can sign in until they are.');
}

export const app = buildApp('admin', { admin: mountAdminRoutes });
