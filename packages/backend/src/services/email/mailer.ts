/**
 * mailer.ts — sends the sign-in code to a person's mailbox. Used only by the admin function.
 *
 *   EMAIL_MODE=ses   Amazon SES (the default on a deployed function). Needs EMAIL_FROM, an address
 *                    or domain verified in SES, and ses:SendEmail on the function's role.
 *   EMAIL_MODE=log   Writes the message to the console. Local development only: on a deployed
 *                    function this is refused, because it would put sign-in codes in CloudWatch.
 *
 * `configured()` is false when sign-in email cannot work (a deployed function with no EMAIL_FROM,
 * or set to `log`); the sign-in routes then answer 503 without touching any account, so the
 * answer reveals nothing about who has an account.
 */
import { isLocalDevelopment } from '../../config/secrets';
import { sendWithSes } from './sesMailer';

export interface MailMessage { to: string; subject: string; text: string }
export interface Mailer {
  configured(): boolean;
  send(message: MailMessage): Promise<void>;
}

export function createMailer(env: NodeJS.ProcessEnv = process.env): Mailer {
  const local = isLocalDevelopment(env);
  const mode  = (env.EMAIL_MODE ?? (local ? 'log' : 'ses')).toLowerCase();
  const from  = env.EMAIL_FROM?.trim();
  return {
    configured: () => (mode === 'ses' && !!from) || (mode === 'log' && local),
    async send(message) {
      if (mode === 'log' && local) {
        console.log(`[mail:local] to=${message.to} subject=${message.subject}\n${message.text}`);
        return;
      }
      if (mode !== 'ses' || !from) throw new Error('Sign-in email is not configured.');
      await sendWithSes({ from, ...message });
    },
  };
}

let current: Mailer | null = null;
export const getMailer = (): Mailer => (current ??= createMailer());
/** Tests put a recording mailer here; pass null to go back to the real one. */
export function setMailerForTests(m: Mailer | null): void { current = m; }
