/**
 * gradeDiagnostics.ts — Turn a failed grade post into something safe to show a tester.
 *
 * The lifecycle test page (docs/lifecycle-test-activity.md) shows why a grade post failed,
 * so the grade client can be fixed without reading CloudWatch for every attempt. Canvas's
 * answer and our own error text are untrusted: they can echo a token, a key, an e-mail
 * address or an address with a course path. Everything goes through `redact`, then is cut
 * short. Real completion never returns any of this to a browser.
 *
 * For the grade client (work package 6, B4): throw a `GradeError` that names the step, so
 * the page can say which one failed.
 *
 *   throw new GradeError('token', { status: res.status, body: res.data });
 *   throw new GradeError('lineitem-host', { message: 'The grade address is not on Canvas' });
 *   throw new GradeError('post', { status: err.response?.status, body: err.response?.data });
 *
 * An axios error thrown without wrapping still works (its status and body are read), with
 * the step shown as "request".
 */
import type { GradeFailure } from '@cap/shared';

export class GradeError extends Error {
  readonly step: string;
  readonly status?: number;
  readonly code?: string;
  readonly body?: unknown;
  readonly kid?: string;
  constructor(step: string, opts: { message?: string; status?: number; code?: string; body?: unknown; kid?: string } = {}) {
    super(opts.message ?? `Grade return failed at the "${step}" step`);
    this.name   = 'GradeError';
    this.step   = step;
    this.status = opts.status;
    this.code   = opts.code;
    this.body   = opts.body;
    this.kid    = opts.kid;
  }
}

const MAX_MESSAGE = 240;
const MAX_BODY    = 600;

/** Remove anything that looks like a secret or an identifier, then shorten. */
export function redact(text: string, max: number): string {
  const cleaned = text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '<private key>')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>')
    .replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer <redacted>')
    .replace(/\b(client_assertion|access_token|refresh_token|client_secret|assertion)(["']?\s*[:=]\s*["']?)[^\s"'&,}]+/gi, '$1$2<redacted>')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/https?:\/\/([^/\s"'<>]+)[^\s"'<>]*/g, 'https://$1/…')
    .replace(/[A-Za-z0-9+/_-]{40,}={0,2}/g, '<long value>')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

function bodyText(data: unknown): string | undefined {
  if (data === null || data === undefined || data === '') return undefined;
  if (typeof data === 'string') return data;
  try { return JSON.stringify(data); } catch { return String(data); }
}

export function describeGradeFailure(err: unknown): GradeFailure {
  const e = err as any;
  const isGradeError = err instanceof GradeError;
  const response = e?.response;
  const raw = isGradeError ? bodyText(e.body) : bodyText(response?.data);
  const status = isGradeError ? e.status : response?.status;
  const code = typeof e?.code === 'string' ? e.code : undefined;
  const step = isGradeError ? e.step : (response || e?.isAxiosError ? 'request' : 'unknown');
  const message = typeof e?.message === 'string' && e.message ? e.message : 'The grade post failed.';

  const failure: GradeFailure = { step, message: redact(message, MAX_MESSAGE) };
  if (typeof status === 'number') failure.status = status;
  if (code) failure.code = redact(code, 40);
  if (raw) failure.body = redact(raw, MAX_BODY);
  // The kid is a public identifier — passed through unredacted so the test
  // page shows exactly what was sent when Canvas answers KidNotFound.
  if (isGradeError && typeof e.kid === 'string' && e.kid) failure.kid = e.kid;
  return failure;
}
