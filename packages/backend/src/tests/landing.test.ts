/**
 * landing.test.ts — The landing page's server side.
 *
 * Guarantees:
 *   1. A verified launch lands on /landing by default, and on /launch when
 *      LTI_LANDING_PAGE=off. A one-time code (never the token) and the phase ride along.
 *   2. GET /session/status reports the stage of the token's own session:
 *      not_started, in_progress, saved, or ended.
 *   3. It always answers 200, even for a finished or deleted session. The landing page
 *      polls it, and a 404 would make the shared client throw the frame to another page.
 *   4. It reads the session from the token, never from the address, and returns no
 *      identifiers, addresses or answers.
 *
 * Runs on an ephemeral port against the JSON-file store. No AWS, no Canvas.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import { setPlatformEnv, startKeyServer, launch as signedLaunch, type KeyServer } from './helpers/fakePlatform';
import { bindPlacement } from './helpers/bindPlacement';

process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';   // suppress app.listen's dev boot
process.env.SESSION_JWT_SECRET = 'landing-test-secret';
process.env.CAP_LOCAL_DB_FILE  = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'cap-landing-test-')), 'db.json');
process.env.FRONTEND_URL       = 'https://app.example.test';
setPlatformEnv();

const SIM_MODULE = 'sim-sales-process';

let server: Server;
let base: string;
let ks: KeyServer;
let api: {
  createSession: (ctx: any) => Promise<{ sessionToken: string }>;
  sessionDb: typeof import('../db/sessionDb')['sessionDb'];
  launchLandingPath: () => string;
};

beforeAll(async () => {
  ks = await startKeyServer();
  const { app }            = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  const { sessionDb }      = await import('../db/sessionDb');
  const orchestrator       = await import('../services/orchestrator/orchestratorService');
  const { launchLandingPath } = await import('../services/lti/ltiService');
  seedLocalStore();
  await bindPlacement('sim-sales-process');   // A7: the test placement opens the simulator
  api = { createSession: orchestrator.createSession as any, sessionDb, launchLandingPath };
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => { server?.close(); await ks?.close(); });

const sessionIdOf = (token: string): string =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;

const newSession = async (learner: string) => {
  const { sessionToken } = await api.createSession({
    canvasUuid: learner, ltiContextId: 'ctx', ltiResourceLinkId: 'link',
    agsEndpoint: 'x', lisResultSourcedId: 'y', moduleId: SIM_MODULE,
  });
  return { token: sessionToken, id: sessionIdOf(sessionToken) };
};

const status = async (token?: string) => {
  const r = await fetch(`${base}/session/status`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { status: r.status, body: await r.json().catch(() => null) as any };
};

// A real, signed launch (helpers/fakePlatform.ts); this file is about where it ends up.
const launch = () => signedLaunch(base, ks);

describe('where a launch lands', () => {
  it('goes to the landing page by default, with a one-time code and the phase', async () => {
    const r = await launch();
    expect(r.status).toBe(302);
    const location = r.headers.get('location') ?? '';
    expect(location.startsWith('https://app.example.test/landing?code=')).toBe(true);
    expect(new URL(location).searchParams.get('token')).toBeNull();
    expect(new URL(location).searchParams.get('phase')).toBeTruthy();
  });

  it('goes straight to the activity when LTI_LANDING_PAGE=off', async () => {
    process.env.LTI_LANDING_PAGE = 'off';
    try {
      const r = await launch();
      expect((r.headers.get('location') ?? '').startsWith('https://app.example.test/launch?code=')).toBe(true);
      expect(api.launchLandingPath()).toBe('/launch');
    } finally { delete process.env.LTI_LANDING_PAGE; }
    expect(api.launchLandingPath()).toBe('/landing');
  });
});

describe('the server\'s list of student pages', () => {
  // The page routes are only served by name in a deployed build. Dropping one makes a
  // direct load or a refresh of that page a 404 there, while local dev and every other
  // test still pass: this happened with /exit. So read the real routes and compare.
  it('includes every page route in the student app', async () => {
    const { STUDENT_PAGES } = await import('../app');
    const appSource = fs.readFileSync(
      path.resolve(__dirname, '../../../frontend-student/src/App.tsx'), 'utf8');
    const routes = [...appSource.matchAll(/<Route\s+path="\/([^"]*)"/g)].map(m => m[1]);
    const pages = routes.filter(r => r !== '' && r !== '*');
    expect(pages.length).toBeGreaterThan(3);                       // the pattern found the routes
    for (const page of pages) expect(STUDENT_PAGES, `route /${page}`).toContain(page);
  });
});

describe('GET /session/status', () => {
  it('reports a new session as not started', async () => {
    const { token } = await newSession('status-new');
    const r = await status(token);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('not_started');
  });

  it('reports progress past the check-in as in progress, with the stage', async () => {
    const { token, id } = await newSession('status-progress');
    await api.sessionDb.updateSession(id, { state: 'LEARNING', phaseReached: 2 });
    const r = await status(token);
    expect(r.body).toMatchObject({ status: 'in_progress', phaseReached: 2 });
  });

  it('reports a paused session as saved', async () => {
    const { token, id } = await newSession('status-saved');
    await api.sessionDb.updateSession(id, { state: 'SAVED', phaseReached: 2 });
    expect((await status(token)).body.status).toBe('saved');
  });

  it('reports a finished or expired session as ended, with a 200', async () => {
    const { token, id } = await newSession('status-ended');
    for (const state of ['COMPLETED', 'EXPIRED', 'INTERRUPTED']) {
      await api.sessionDb.updateSession(id, { state });
      const r = await status(token);
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ status: 'ended', kind: 'activity', testMode: false });
    }
  });

  it('reports a deleted session as ended, not as a 404', async () => {
    // Completing a session deletes its record, so this is what a student sees after finishing.
    const { token, id } = await newSession('status-deleted');
    await api.sessionDb.deleteSession(id);
    const r = await status(token);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'ended', kind: 'activity', testMode: false });
  });

  it('answers for the token\'s own session, whatever else exists', async () => {
    const a = await newSession('status-own-a');
    const b = await newSession('status-own-b');
    await api.sessionDb.updateSession(b.id, { state: 'LEARNING', phaseReached: 3 });
    expect((await status(a.token)).body.status).toBe('not_started');
    expect((await status(b.token)).body.status).toBe('in_progress');
  });

  it('returns only a status, the kind of activity, a stage and an attempt number', async () => {
    const { token, id } = await newSession('status-keys');
    await api.sessionDb.updateSession(id, { state: 'LEARNING', phaseReached: 2 });
    const body = (await status(token)).body;
    expect(Object.keys(body).sort()).toEqual(['attemptNumber', 'kind', 'phaseReached', 'status', 'testMode']);
  });

  it('needs a token', async () => {
    expect((await status()).status).toBe(401);
  });
});
