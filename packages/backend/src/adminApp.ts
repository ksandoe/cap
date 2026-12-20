/** The admin function's app: /admin/* and the admin app. */
import { buildApp } from './appBuilder';
import { mountAdminRoutes } from './adminRoutes';
import { getMailer } from './services/email/mailer';

// Nobody can sign in without a code, and a code needs mail. Say so at start-up, in the logs, not at the first sign-in.
if (!getMailer().configured()) {
  console.warn('[admin] Sign-in email is not configured: set EMAIL_FROM to an address or domain verified in Amazon SES (infra/lambda.md). Nobody can sign in until it is.');
}

export const app = buildApp('admin', { admin: mountAdminRoutes });
