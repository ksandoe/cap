/**
 * launchCode.ts (test helper) — the session token a launch hands over (A3).
 *
 * A launch redirects with a one-time code, never the token. Tests that need the token exchange
 * the code exactly as the student app does: POST /launch-code/exchange.
 */
export async function tokenFromRedirect(base: string, r: Response): Promise<string> {
  const code = new URL(r.headers.get('location') ?? '').searchParams.get('code') ?? '';
  if (!code) return '';
  const x = await fetch(`${base}/launch-code/exchange`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
  });
  if (!x.ok) return '';
  return ((await x.json()) as { sessionToken: string }).sessionToken;
}
