/**
 * launchVerification.test.ts — work package 6, A1 (verify the launch token) and A2 (real state
 * and nonce). One test per check, each with a launch that is valid except for that one thing,
 * so removing the check makes its test fail.
 *
 * Guarantees:
 *   1. A valid launch is accepted once, and the learner key is computed as before.
 *   2. Refused: a token not signed by the platform's key (another key, HS256, "none"); the wrong
 *      issuer, audience or deployment; several audiences without ours as azp; expired, too old
 *      or not yet valid; another login's nonce, no nonce, a replayed launch; a state CAP did not
 *      issue, an expired state, a session token posing as a state (and a state is never accepted
 *      as a session token); a non-resource-link launch,
 *      another LTI version, no resource link, no subject.
 *   3. A refused launch creates no session, shows the student a reference code, and logs the
 *      same code with the reason, never the token, state, nonce or subject.
 *   4. Missing settings or an unreachable key set refuse every launch (503), and a rotated
 *      platform key is picked up.
 *
 * A fake platform (helpers/fakePlatform.ts) signs launches and serves its key set on this
 * machine. No Canvas, no AWS.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import { SignJWT, generateKeyPair } from 'jose';
import {
  setPlatformEnv, startKeyServer, login, idToken, postLaunch, launch,
  CLAIM, PLATFORM, CLIENT, SUB, type KeyServer,
} from './helpers/fakePlatform';
import { bindPlacement } from './helpers/bindPlacement';
import { tokenFromRedirect } from './helpers/launchCode';

process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';
process.env.SESSION_JWT_SECRET = 'launch-verification-test-secret';
process.env.LEARNER_KEY_SECRET = 'launch-verification-learner-secret';
process.env.CAP_LOCAL_DB_FILE  = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-launchverify-test-')), 'db.json');
process.env.FRONTEND_URL       = 'https://app.example.test';
setPlatformEnv();

let server: Server;
let base = '';
let ks: KeyServer;
let otherKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let api: {
  deriveLearnerKey: (iss: string, sub: string) => string;
  issueSessionToken: (p: any) => Promise<string>;
  clearKeys: () => void;
  sessions: () => number;
};

beforeAll(async () => {
  ks = await startKeyServer();
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const { app } = await import('../app');
  const { seedLocalStore, localModuleConfigDb } = await import('../db/localStore');
  const { PILOT_ASSIGNMENT } = await import('@cap/sim-engine');
  seedLocalStore();
  await bindPlacement('sim-sales-process');   // A7: the test placement opens the simulator
  await localModuleConfigDb.saveConfig({
    moduleId: 'sim-sales-process', overallMin: 60, dimensionFloor: 40,
    activityKind: 'sim', simAssignmentId: PILOT_ASSIGNMENT.id,
  });
  const { deriveLearnerKey } = await import('../services/identity/learnerKey');
  const { issueSessionToken } = await import('../services/identity/sessionToken');
  const { clearPlatformKeyCacheForTests } = await import('../services/lti/launchVerification');
  api = {
    deriveLearnerKey, issueSessionToken, clearKeys: clearPlatformKeyCacheForTests,
    sessions: () => {
      const data = JSON.parse(fs.readFileSync(process.env.CAP_LOCAL_DB_FILE!, 'utf8'));
      return (data['cap-sessions'] ?? []).length;
    },
  };
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => { server?.close(); await ks?.close(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const tokenPayload = async (r: Response) => {
  const t = await tokenFromRedirect(base, r);
  return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
};

/** Post a launch, expect it refused for `reason`, and check what the student and the log see. */
async function refused(reason: string, send: () => Promise<Response>, status = 400) {
  const before = api.sessions();
  const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const r = await send();
  const text = await r.text();
  const lines = spy.mock.calls.filter(c => String(c[0]).includes('LTI_LAUNCH_FAILED'));
  spy.mockRestore();
  expect(r.status, reason).toBe(status);
  expect(lines, 'one LTI_LAUNCH_FAILED line').toHaveLength(1);
  const payload = lines[0][1] as any;
  expect(payload.reason).toBe(reason);
  expect(text).toContain(payload.ref);                       // the student sees the same reference
  expect(Object.keys(payload).sort()).toEqual(['reason', 'ref']);
  expect(api.sessions(), 'a refused launch creates no session').toBe(before);
}

describe('a valid launch', () => {
  it('is accepted, and the learner key is the same one as before verification existed', async () => {
    const r = await launch(base, ks);
    expect(r.status).toBe(302);
    expect((await tokenPayload(r)).canvasUuid).toBe(api.deriveLearnerKey(PLATFORM, SUB));
  });

  it('is accepted once: posting the same launch again is refused as a replay', async () => {
    const { state, nonce } = await login(base);
    const fields = { id_token: await idToken(ks, nonce), state };
    expect((await postLaunch(base, fields)).status).toBe(302);
    await refused('REPLAY', () => postLaunch(base, fields));
  });

  it('accepts an audience list that names us, when azp is ours', async () => {
    expect((await launch(base, ks, { azp: CLIENT }, { aud: [CLIENT, 'someone-else'] })).status).toBe(302);
  });
});

describe('the signature', () => {
  it('refuses a token signed by another key that claims the platform key id', async () => {
    await refused('TOKEN_SIGNATURE', () => launch(base, ks, {}, { key: otherKey }));
  });
  it('refuses HS256, even keyed with a value an attacker could know', async () => {
    await refused('TOKEN_SIGNATURE', async () => {
      const { state, nonce } = await login(base);
      const t = await new SignJWT({ sub: SUB, nonce, [CLAIM.deployment]: 'test-deployment-1', [CLAIM.messageType]: 'LtiResourceLinkRequest',
        [CLAIM.version]: '1.3.0', [CLAIM.resourceLink]: { id: 'l' } })
        .setProtectedHeader({ alg: 'HS256', kid: ks.kid }).setIssuer(PLATFORM).setAudience(CLIENT)
        .setIssuedAt().setExpirationTime('5m').sign(new TextEncoder().encode(CLIENT));
      return postLaunch(base, { id_token: t, state });
    });
  });
  it('refuses an unsigned ("none") token', async () => {
    await refused('TOKEN_SIGNATURE', async () => {
      const { state, nonce } = await login(base);
      const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const now = Math.floor(Date.now() / 1000);
      const t = `${b64({ alg: 'none' })}.${b64({ iss: PLATFORM, aud: CLIENT, sub: SUB, nonce, iat: now, exp: now + 300 })}.`;
      return postLaunch(base, { id_token: t, state });
    });
  });
  it('refuses a key id the platform does not publish', async () => {
    await refused('TOKEN_SIGNATURE', () => launch(base, ks, {}, { kid: 'not-a-platform-key' }));
  });
});

describe('who the token is from and for', () => {
  it('refuses another issuer', async () => {
    await refused('TOKEN_ISSUER', () => launch(base, ks, {}, { iss: 'https://other-canvas.example.test' }));
  });
  it('refuses another client (Canvas signs every school\'s launches with the same keys)', async () => {
    await refused('TOKEN_AUDIENCE', () => launch(base, ks, {}, { aud: 'another-schools-client' }));
  });
  it('refuses an audience list that names us when azp is someone else\'s', async () => {
    await refused('TOKEN_AUDIENCE', () => launch(base, ks, { azp: 'someone-else' }, { aud: [CLIENT, 'someone-else'] }));
  });
  it('refuses another deployment of the tool', async () => {
    await refused('DEPLOYMENT', () => launch(base, ks, { [CLAIM.deployment]: 'another-deployment' }));
  });
  it('refuses a launch with no deployment', async () => {
    await refused('DEPLOYMENT', () => launch(base, ks, { [CLAIM.deployment]: undefined }));
  });
});

describe('time', () => {
  const now = () => Math.floor(Date.now() / 1000);
  it('refuses an expired token', async () => {
    await refused('TOKEN_EXPIRED', () => launch(base, ks, {}, { iat: now() - 600, exp: now() - 120 }));
  });
  it('refuses a token issued more than ten minutes ago, even if it has not expired', async () => {
    await refused('TOKEN_EXPIRED', () => launch(base, ks, {}, { iat: now() - 15 * 60, exp: now() + 3600 }));
  });
  it('accepts a minute of clock difference', async () => {
    expect((await launch(base, ks, {}, { iat: now() + 30 })).status).toBe(302);
  });
});

describe('state and nonce', () => {
  it('refuses a token issued for another login', async () => {
    await refused('NONCE_MISMATCH', async () => {
      const first = await login(base);
      const second = await login(base);
      return postLaunch(base, { id_token: await idToken(ks, first.nonce), state: second.state });
    });
  });
  it('refuses a token with no nonce', async () => {
    await refused('TOKEN_INVALID', async () => {
      const { state } = await login(base);
      return postLaunch(base, { id_token: await idToken(ks, undefined), state });
    });
  });
  it('refuses a state CAP did not issue', async () => {
    await refused('STATE_INVALID', async () => {
      const { nonce } = await login(base);
      const forged = await new SignJWT({ nonce }).setProtectedHeader({ alg: 'HS256' }).setIssuer('cap')
        .setAudience('cap-lti-state').setExpirationTime('5m').sign(new TextEncoder().encode('guessed-secret'));
      return postLaunch(base, { id_token: await idToken(ks, nonce), state: forged });
    });
  });
  it('refuses a session token offered as a state (the two are signed with different keys)', async () => {
    await refused('STATE_INVALID', async () => {
      const { nonce } = await login(base);
      const session = await api.issueSessionToken({ sessionId: 's', tempUserId: 't', moduleId: 'm', currentPhase: 1, nonce } as any);
      return postLaunch(base, { id_token: await idToken(ks, nonce), state: session });
    });
  });
  it('a login state is not a session token (session tokens are checked with the raw secret and no audience)', async () => {
    const { verifySessionToken } = await import('../services/identity/sessionToken');
    const { state } = await login(base);
    await expect(verifySessionToken(state)).rejects.toThrow();
  });
  it('refuses a state older than ten minutes', async () => {
    const { state, nonce } = await login(base);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await refused('STATE_INVALID', async () => postLaunch(base, { id_token: await idToken(ks, nonce), state }));
  });
  it('refuses a launch with no state or no token', async () => {
    const { state, nonce } = await login(base);
    await refused('BAD_REQUEST', () => postLaunch(base, { id_token: 'x'.repeat(10) }));
    await refused('BAD_REQUEST', async () => postLaunch(base, { id_token: await idToken(ks, nonce) }));
    await refused('BAD_REQUEST', () => postLaunch(base, { state }));
  });
});

describe('what kind of launch', () => {
  it('refuses a deep-linking request', async () => {
    await refused('MESSAGE_TYPE', () => launch(base, ks, { [CLAIM.messageType]: 'LtiDeepLinkingRequest' }));
  });
  it('refuses another LTI version', async () => {
    await refused('VERSION', () => launch(base, ks, { [CLAIM.version]: '1.1' }));
  });
  it('refuses a launch with no resource link', async () => {
    await refused('TOKEN_INVALID', () => launch(base, ks, { [CLAIM.resourceLink]: undefined }));
  });
  it('refuses a launch with no subject', async () => {
    await refused('NO_SUBJECT', () => launch(base, ks, { sub: undefined }));
  });
});

describe('the server side', () => {
  it('refuses every launch when a setting is missing', async () => {
    for (const name of ['LTI_PLATFORM_URL', 'LTI_PLATFORM_JWKS_URL', 'LTI_CLIENT_ID', 'LTI_DEPLOYMENT_ID']) {
      const saved = process.env[name];
      const { state, nonce } = await login(base);
      const t = await idToken(ks, nonce);
      delete process.env[name];
      try { await refused('NOT_CONFIGURED', () => postLaunch(base, { id_token: t, state }), 503); }
      finally { process.env[name] = saved; }
    }
  });
  it('refuses a key-set address that is not https (unless on this machine)', async () => {
    const { launchConfig } = await import('../services/lti/launchVerification');
    const env = { LTI_PLATFORM_URL: PLATFORM, LTI_CLIENT_ID: CLIENT, LTI_DEPLOYMENT_ID: 'd' };
    expect(launchConfig({ ...env, LTI_PLATFORM_JWKS_URL: 'http://keys.example.test/jwks' })).toBeNull();
    expect(launchConfig({ ...env, LTI_PLATFORM_JWKS_URL: 'https://keys.example.test/jwks' })).not.toBeNull();
    expect(launchConfig({ ...env, LTI_PLATFORM_JWKS_URL: 'not a url' })).toBeNull();
  });
  it('refuses every launch while the key set cannot be fetched, then works again', async () => {
    api.clearKeys();
    ks.fail(true);
    try { await refused('KEYS_UNAVAILABLE', () => launch(base, ks), 503); }
    finally { ks.fail(false); api.clearKeys(); }
    expect((await launch(base, ks)).status).toBe(302);
  });
  it('picks up a rotated platform key without a restart', async () => {
    expect((await launch(base, ks)).status).toBe(302);
    const fetchesBefore = ks.fetches();
    await ks.rotate();
    await new Promise(r => setTimeout(r, 50));
    const r = await launch(base, ks);
    // jose refetches for an unknown key id, but at most once every 30 seconds; clear the cache
    // if this run already refetched recently.
    if (r.status !== 302) { api.clearKeys(); expect((await launch(base, ks)).status).toBe(302); }
    expect(ks.fetches()).toBeGreaterThan(fetchesBefore);
  });
  it('never logs the token, the state, the nonce or the subject', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { state, nonce } = await login(base);
    const t = await idToken(ks, nonce, {}, { aud: 'wrong-client' });
    await postLaunch(base, { id_token: t, state });
    const printed = JSON.stringify(spy.mock.calls);
    spy.mockRestore();
    for (const secret of [t, state, nonce, SUB, t.split('.')[1]]) expect(printed).not.toContain(secret);
  });
});
