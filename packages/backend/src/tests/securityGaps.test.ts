/**
 * securityGaps.test.ts — the three pre-launch gaps closed before production
 * (docs/pre-launch-review-list.md rows 3, 5 and 6; work package 6 A3 and A8).
 *
 * Guarantees:
 *   Row 3 (A3), one-time launch codes:
 *     1. A launch's address carries a code and never the session token.
 *     2. The code exchanges once for a session token of that session; a second exchange, an
 *        unknown code, a malformed code and an expired code are all refused alike.
 *     3. Only the code's hash is stored.
 *     4. POST /session/launch-code needs a session token and gives a code for that session only.
 *   Row 5, session ownership:
 *     5. Every /session/:id route refuses an id that is not the token's own session (403
 *        NOT_YOUR_SESSION), and the other session is untouched. The token's own id still works.
 *   Row 6 (A8), framing:
 *     6. With FRAME_ANCESTORS set, every student response (the launch and the setup page included)
 *        sends frame-ancestors 'self' plus those origins, and no X-Frame-Options.
 *     7. Entries that are not origins are ignored; unset sends nothing; the admin function sends
 *        frame-ancestors 'none' and X-Frame-Options DENY.
 *
 * Runs on an ephemeral port against the JSON-file store. No AWS, no Canvas.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import { setPlatformEnv, startKeyServer, launch as signedLaunch, CLAIM, ROLE, type KeyServer } from './helpers/fakePlatform';
import { bindPlacement } from './helpers/bindPlacement';
import { tokenFromRedirect } from './helpers/launchCode';

process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';   // suppress app.listen's dev boot
process.env.SESSION_JWT_SECRET = 'security-gaps-test-secret';
const DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-securitygaps-test-')), 'db.json');
process.env.CAP_LOCAL_DB_FILE  = DB_FILE;
process.env.FRONTEND_URL       = 'https://app.example.test';
// Read when the app is built, so set before it is imported. One entry is not an origin.
process.env.FRAME_ANCESTORS    = 'https://canvas.example.test, https://*.lms.example.test not-an-origin';
setPlatformEnv();

let server: Server;
let base = '';
let ks: KeyServer;
let framing: typeof import('../config/framing');

beforeAll(async () => {
  ks = await startKeyServer();
  const { app }            = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  framing = await import('../config/framing');
  seedLocalStore();
  await bindPlacement('sim-sales-process');
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => { server?.close(); await ks?.close(); delete process.env.FRAME_ANCESTORS; });

const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
const codeOf = (r: Response) => new URL(r.headers.get('location') ?? '').searchParams.get('code') ?? '';

const exchange = (code: unknown) => fetch(`${base}/launch-code/exchange`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
});

const asToken = (token: string, method: string, p: string, body?: unknown) => fetch(`${base}${p}`, {
  method,
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

/** A launch as this student; returns the redirect response. */
const launchAs = (sub: string) => signedLaunch(base, ks, { sub });

describe('row 3: one-time launch codes instead of tokens in the address', () => {
  it('puts a code in the address, never the session token', async () => {
    const r = await launchAs('code-student-1');
    expect(r.status).toBe(302);
    const location = r.headers.get('location') ?? '';
    const url = new URL(location);
    expect(url.searchParams.get('token')).toBeNull();
    expect(codeOf(r)).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    // Nothing JWT-shaped anywhere in the address.
    expect(location).not.toMatch(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./);
  });

  it('exchanges a code once, for a token of that session', async () => {
    const r = await launchAs('code-student-2');
    const code = codeOf(r);
    const first = await exchange(code);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const { sessionToken } = await first.json() as any;
    const status = await asToken(sessionToken, 'GET', '/session/status');
    expect(status.status).toBe(200);

    const again = await exchange(code);
    expect(again.status).toBe(400);
    expect(((await again.json()) as any).error.code).toBe('CODE_INVALID');
  });

  it('refuses unknown, malformed and missing codes the same way', async () => {
    for (const code of ['A'.repeat(43), 'not a code!', '', undefined, 12345, { $ne: null }]) {
      const r = await exchange(code);
      expect(r.status).toBe(400);
      expect(((await r.json()) as any).error.code).toBe('CODE_INVALID');
    }
  });

  it('refuses an expired code', async () => {
    const code = codeOf(await launchAs('code-student-3'));
    const later = Date.now() + 121_000;   // default lifetime 120 s
    const spy = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      expect((await exchange(code)).status).toBe(400);
    } finally { spy.mockRestore(); }
  });

  it('stores only the code\'s hash', async () => {
    const code = codeOf(await launchAs('code-student-4'));
    const stored = fs.readFileSync(DB_FILE, 'utf8');
    expect(stored).toContain('cap-launch-codes');
    expect(stored).not.toContain(code);
    expect(stored).not.toMatch(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./);   // no token stored either
  });

  it('gives the new-tab button a code for the caller\'s own session, and only with a token', async () => {
    expect((await fetch(`${base}/session/launch-code`, { method: 'POST' })).status).toBe(401);

    const token = await tokenFromRedirect(base, await launchAs('code-student-5'));
    const r = await asToken(token, 'POST', '/session/launch-code');
    expect(r.status).toBe(200);
    const { code } = await r.json() as any;
    const x = await exchange(code);
    expect(x.status).toBe(200);
    const { sessionToken } = await x.json() as any;
    const a = claimsOf(token), b = claimsOf(sessionToken);
    expect(b.sessionId).toBe(a.sessionId);
    expect(b.moduleId).toBe(a.moduleId);
    expect(b.canvasUuid).toBe(a.canvasUuid);
  });
});

describe('row 5: a session route serves only the token\'s own session', () => {
  it('refuses another session\'s id on every /session/:id route, and leaves it untouched', async () => {
    const tokenA = await tokenFromRedirect(base, await launchAs('owner-a'));
    const tokenB = await tokenFromRedirect(base, await launchAs('owner-b'));
    const idA = claimsOf(tokenA).sessionId;
    const idB = claimsOf(tokenB).sessionId;
    expect(idA).not.toBe(idB);

    const before = await (await asToken(tokenB, 'GET', `/session/${idB}`)).json() as any;

    const routes: [string, string, unknown?][] = [
      ['GET',  `/session/${idB}`],
      ['POST', `/session/${idB}/checkin`, { responses: [] }],
      ['POST', `/session/${idB}/checkpoint`, { blockId: 'x', answer: '1' }],
      ['POST', `/session/${idB}/verify-sap`],
      ['GET',  `/session/${idB}/verify-status`],
      ['POST', `/session/${idB}/complete`, { evaluation: {}, transcript: [] }],
      ['POST', `/session/${idB}/progress`, { activityStep: 7 }],
      ['POST', `/session/${idB}/save`],
      ['POST', `/session/${idB}/retry`, { toPhase: 3 }],
    ];
    for (const [method, p, body] of routes) {
      const r = await asToken(tokenA, method, p, body);
      expect(r.status, `${method} ${p}`).toBe(403);
      expect(((await r.json()) as any).error.code).toBe('NOT_YOUR_SESSION');
    }

    const after = await (await asToken(tokenB, 'GET', `/session/${idB}`)).json() as any;
    expect(after.state).toBe(before.state);
    expect(after.activityStep).toBe(before.activityStep);

    // The token's own session still works.
    expect((await asToken(tokenA, 'GET', `/session/${idA}`)).status).toBe(200);
    expect((await asToken(tokenA, 'POST', `/session/${idA}/progress`, { activityStep: 1 })).status).toBe(200);
  });
});

describe('row 6: only Canvas may frame the student app', () => {
  const expected = "frame-ancestors 'self' https://canvas.example.test https://*.lms.example.test";

  it('sends the policy on API responses, the launch redirect and the setup page, with no X-Frame-Options', async () => {
    const health = await fetch(`${base}/health`);
    expect(health.headers.get('content-security-policy')).toBe(expected);
    expect(health.headers.get('x-frame-options')).toBeNull();

    const launch = await launchAs('frame-student');
    expect(launch.headers.get('content-security-policy')).toBe(expected);

    const setup = await signedLaunch(base, ks, {
      [CLAIM.resourceLink]: { id: 'frame-unmapped' }, [CLAIM.roles]: [ROLE.instructor],
    });
    expect(setup.status).toBe(200);
    expect(setup.headers.get('content-security-policy')).toBe(expected);
  });

  it('ignores entries that are not origins, sends nothing when unset, and never frames the admin app', () => {
    const parsed = framing.parseFrameAncestors('https://a.example.test, http://evil.example.test *, javascript:x https://b.example.test/');
    expect(parsed.origins).toEqual(['https://a.example.test', 'https://b.example.test']);
    expect(parsed.invalid).toEqual(['http://evil.example.test', '*', 'javascript:x']);

    expect(framing.framingHeaders('student', {})).toEqual({});
    expect(framing.framingHeaders('student', { FRAME_ANCESTORS: 'http://localhost:3003' }))
      .toEqual({ 'Content-Security-Policy': "frame-ancestors 'self' http://localhost:3003" });
    expect(framing.framingHeaders('admin', { FRAME_ANCESTORS: 'https://canvas.example.test' }))
      .toEqual({ 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' });
  });
});
