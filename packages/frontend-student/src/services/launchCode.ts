/**
 * launchCode.ts — signing in with a one-time code from the address (work package 6, A3).
 *
 * A launch, and the landing page's new-tab button, put a one-time code in the address instead of
 * the session token. The page exchanges it once (POST /launch-code/exchange) and holds the token
 * in memory only, then takes the code out of the address so a reload or a copied link carries
 * nothing that works.
 */
import { api } from './api';

// React runs effects twice in development (StrictMode); a code works once, so both runs must
// share one exchange.
const exchanges = new Map<string, Promise<string>>();

/** The session token for a one-time code. Rejects if the code is unknown, used or expired. */
export function exchangeLaunchCode(code: string): Promise<string> {
  let p = exchanges.get(code);
  if (!p) {
    p = api.launchCode.exchange(code).then(r => r.sessionToken);
    exchanges.set(code, p);
  }
  return p;
}

/** Take the code out of the address bar, keeping the rest of the address. */
export function dropCodeFromAddress(): void {
  const u = new URL(window.location.href);
  if (!u.searchParams.has('code')) return;
  u.searchParams.delete('code');
  window.history.replaceState(window.history.state, '', `${u.pathname}${u.search}${u.hash}`);
}

/** A query string for /launch in a new tab: the given code plus the original non-secret parameters. */
export function newTabQuery(originalSearch: string, code: string): string {
  const p = new URLSearchParams(originalSearch);
  p.delete('code');
  p.delete('token');
  p.set('code', code);
  return p.toString();
}
