/**
 * framing.ts — who may put CAP in a frame (work package 6, A8; pre-launch review list row 6).
 *
 * The student function is framed by Canvas (the landing page and the setup page live in the
 * assignment's frame) and by nobody else. It sends
 *     Content-Security-Policy: frame-ancestors 'self' <FRAME_ANCESTORS>
 * on every response. FRAME_ANCESTORS is a space- or comma-separated list of origins, such as the
 * Canvas instance's address and any custom domain it is reached at. The addresses are
 * configuration, never written in the repository. No X-Frame-Options on the student function:
 * DENY or SAMEORIGIN would block Canvas too.
 *
 * The admin function is never framed: frame-ancestors 'none', and X-Frame-Options: DENY for
 * older browsers.
 *
 * FRAME_ANCESTORS unset on the student function sends no header (any site could frame it), and
 * a deployed function says so in the log at every start (studentRoutes.ts). Production must set
 * it (docs/readiness/security-review.md §5).
 */
import type { AppKind } from './secrets';

/** An origin we accept: https://host[:port], optionally https://*.host; http only for localhost. */
const ORIGIN = /^(https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?|http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?)$/i;

export interface FrameAncestors { origins: string[]; invalid: string[] }

export function parseFrameAncestors(raw: string | undefined): FrameAncestors {
  const entries = (raw ?? '').split(/[\s,]+/).map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
  return {
    origins: entries.filter(e => ORIGIN.test(e)),
    invalid: entries.filter(e => !ORIGIN.test(e)),
  };
}

/** The headers this kind of function sends on every response. */
export function framingHeaders(kind: AppKind, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (kind === 'admin') {
    return { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' };
  }
  const { origins } = parseFrameAncestors(env.FRAME_ANCESTORS);
  if (origins.length === 0) return {};
  return { 'Content-Security-Policy': `frame-ancestors 'self' ${origins.join(' ')}` };
}
