/**
 * appSplit.test.ts — the admin app runs apart from the student app.
 * See docs/decisions/2026-12-admin-split.md.
 *
 * Guarantees:
 *   1. Admin tokens use their own secret, audience and role. A token signed with the student
 *      secret never passes as an admin token, and an admin token never passes as a student
 *      token, in either function.
 *   2. A deployed function refuses to start without its own secret(s), refuses an admin secret
 *      equal to the student one, and the combined app refuses to start inside a Lambda.
 *   3. The student function answers nothing under /admin and has no authoring route; the admin
 *      function answers nothing of the launch, key address or student API.
 *   4. The bundles are separate: the student bundle contains no admin code, and the admin bundle
 *      contains no launch or student-API code.
 *
 * Ephemeral ports, no AWS, no Canvas.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { SignJWT } from 'jose';
import * as esbuild from 'esbuild';

// The handlers call the secrets loader first. Spy on it (the real one reads AWS) to see WHICH
// secrets each function says it cannot start without.
const loader = vi.hoisted(() => ({ calls: [] as any[] }));
vi.mock('../config/secretsManager', async (orig) => ({
  ...(await orig<typeof import('../config/secretsManager')>()),
  loadSecretsIntoEnv: async (opts?: any) => { loader.calls.push(opts); return {}; },
}));

process.env.USE_LOCAL_DB      = 'true';
process.env.NODE_ENV          = 'production';
process.env.CAP_LOCAL_DB_FILE = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'cap-split-test-')), 'db.json');

const REAL_A = 'a'.repeat(40);
const REAL_B = 'b'.repeat(40);
const REAL_C = 'c'.repeat(40);
const deployed = (extra: Record<string, string> = {}): NodeJS.ProcessEnv =>
  ({ USE_LOCAL_DB: 'false', ...extra }) as NodeJS.ProcessEnv;

type Api = {
  buildApp: typeof import('../appBuilder')['buildApp'];
  mountStudentRoutes: typeof import('../studentRoutes')['mountStudentRoutes'];
  mountAdminRoutes: typeof import('../adminRoutes')['mountAdminRoutes'];
  issueSessionToken: typeof import('../services/identity/sessionToken')['issueSessionToken'];
  verifySessionToken: typeof import('../services/identity/sessionToken')['verifySessionToken'];
  issueAdminToken: typeof import('../services/identity/adminToken')['issueAdminToken'];
  verifyAdminToken: typeof import('../services/identity/adminToken')['verifyAdminToken'];
  assertProductionSecrets: typeof import('../config/secrets')['assertProductionSecrets'];
};
let api: Api;
let student: Server, admin: Server, combined: Server;
let studentBase = '', adminBase = '', combinedBase = '';

const listen = (app: any): Promise<[Server, string]> => new Promise(resolve => {
  const s = app.listen(0, () => resolve([s, `http://127.0.0.1:${(s.address() as AddressInfo).port}`]));
});
const secretKey = (v: string) => new TextEncoder().encode(v);
const DEV_ADMIN = 'dev-admin-jwt-change-me';

beforeAll(async () => {
  const builder = await import('../appBuilder');
  const sr = await import('../studentRoutes');
  const ar = await import('../adminRoutes');
  const st = await import('../services/identity/sessionToken');
  const at = await import('../services/identity/adminToken');
  const sec = await import('../config/secrets');
  const { seedLocalStore } = await import('../db/localStore');
  seedLocalStore();
  api = {
    buildApp: builder.buildApp, mountStudentRoutes: sr.mountStudentRoutes, mountAdminRoutes: ar.mountAdminRoutes,
    issueSessionToken: st.issueSessionToken, verifySessionToken: st.verifySessionToken,
    issueAdminToken: at.issueAdminToken, verifyAdminToken: at.verifyAdminToken,
    assertProductionSecrets: sec.assertProductionSecrets,
  };
  [student, studentBase]   = await listen(api.buildApp('student', { student: api.mountStudentRoutes }));
  [admin, adminBase]       = await listen(api.buildApp('admin',   { admin: api.mountAdminRoutes }));
  [combined, combinedBase] = await listen(api.buildApp('all',     { student: api.mountStudentRoutes, admin: api.mountAdminRoutes }));
});
afterAll(() => { student?.close(); admin?.close(); combined?.close(); });

const studentToken = () => api.issueSessionToken({
  sessionId: 's1', tempUserId: 'tu1', moduleId: 'm1', currentPhase: 1 });
// The seeded local accounts (db/localStore.ts): one person per role, plus cap@cap.local with all four.
const adminToken = (role: 'admin' | 'author' | 'instructor' | 'researcher' = 'admin') => api.issueAdminToken(`${role}@cap.local`);
const get = (base: string, p: string, token?: string) =>
  fetch(base + p, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

describe('admin tokens', () => {
  it('name a person, and carry the admin audience and issuer', async () => {
    const token = await adminToken('instructor');
    const payload = await api.verifyAdminToken(token);
    expect(payload.email).toBe('instructor@cap.local');
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    expect(claims).toMatchObject({ aud: 'cap-admin', iss: 'cap', sub: 'instructor@cap.local' });
    expect(claims.role).toBeUndefined();         // roles are read from the account, never from the token
    expect(claims.roles).toBeUndefined();
  });

  it('are not student tokens: the student verifier refuses one', async () => {
    await expect(api.verifySessionToken(await adminToken())).rejects.toThrow();
  });

  it('are refused when signed with the STUDENT secret, even naming a real person', async () => {
    const forged = await new SignJWT({ sessionId: 'admin_x', tempUserId: 'admin@cap.local', moduleId: '', currentPhase: 0, email: 'admin@cap.local' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('cap').setAudience('cap-admin').setSubject('admin@cap.local')
      .setExpirationTime('1h').sign(secretKey('dev-secret-change-me'));
    await expect(api.verifyAdminToken(forged)).rejects.toThrow();
  });

  it('are refused without the admin audience, without an email, or when the email and subject differ', async () => {
    const base = { sessionId: 'a', tempUserId: 'a', moduleId: '', currentPhase: 0 };
    const sign = (claims: object, aud?: string, sub?: string) => {
      const j = new SignJWT({ ...base, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuer('cap').setExpirationTime('1h');
      if (aud) j.setAudience(aud);
      if (sub) j.setSubject(sub);
      return j.sign(secretKey(DEV_ADMIN));
    };
    const who = { email: 'admin@cap.local' };
    await expect(api.verifyAdminToken(await sign(who, undefined, 'admin@cap.local'))).rejects.toThrow();            // no audience
    await expect(api.verifyAdminToken(await sign(who, 'someone-else', 'admin@cap.local'))).rejects.toThrow();     // wrong audience
    await expect(api.verifyAdminToken(await sign({}, 'cap-admin', 'admin@cap.local'))).rejects.toThrow();          // no email
    await expect(api.verifyAdminToken(await sign(who, 'cap-admin', 'someone@cap.local'))).rejects.toThrow();      // subject differs
    await expect(api.verifyAdminToken(await sign(who, 'cap-admin', 'admin@cap.local'))).resolves.toMatchObject(who); // control
  });
});

describe('start-up checks', () => {
  it('the student function needs the student secrets and not the admin one', () => {
    const ok = deployed({ SESSION_JWT_SECRET: REAL_A, LEARNER_KEY_SECRET: REAL_B });
    expect(() => api.assertProductionSecrets(ok, 'student')).not.toThrow();
    expect(() => api.assertProductionSecrets(deployed({ LEARNER_KEY_SECRET: REAL_B }), 'student')).toThrowError(/SESSION_JWT_SECRET is not set/);
  });

  it('the admin function needs only the admin secret', () => {
    expect(() => api.assertProductionSecrets(deployed({ ADMIN_JWT_SECRET: REAL_C }), 'admin')).not.toThrow();
    expect(() => api.assertProductionSecrets(deployed(), 'admin')).toThrowError(/ADMIN_JWT_SECRET is not set/);
    expect(() => api.assertProductionSecrets(deployed({ ADMIN_JWT_SECRET: DEV_ADMIN }), 'admin'))
      .toThrowError(/ADMIN_JWT_SECRET is set to the public development default/);
  });

  it('refuses an admin secret equal to the student secret', () => {
    const same = deployed({ SESSION_JWT_SECRET: REAL_A, LEARNER_KEY_SECRET: REAL_B, ADMIN_JWT_SECRET: REAL_A });
    expect(() => api.assertProductionSecrets(same, 'student')).toThrowError(/must differ from SESSION_JWT_SECRET/);
    expect(() => api.assertProductionSecrets(same, 'admin')).toThrowError(/must differ from SESSION_JWT_SECRET/);
    expect(() => api.assertProductionSecrets(same, 'all')).toThrowError(/must differ from SESSION_JWT_SECRET/);
  });

  it('the combined kind needs all three', () => {
    const two = deployed({ SESSION_JWT_SECRET: REAL_A, LEARNER_KEY_SECRET: REAL_B });
    expect(() => api.assertProductionSecrets(two, 'all')).toThrowError(/ADMIN_JWT_SECRET is not set/);
    expect(() => api.assertProductionSecrets({ ...two, ADMIN_JWT_SECRET: REAL_C } as NodeJS.ProcessEnv, 'all')).not.toThrow();
  });

  it('warns, by name, when a function holds the other side\'s secret', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      api.assertProductionSecrets(deployed({ ADMIN_JWT_SECRET: REAL_C, SESSION_JWT_SECRET: REAL_A }), 'admin');
      api.assertProductionSecrets(deployed({ SESSION_JWT_SECRET: REAL_A, LEARNER_KEY_SECRET: REAL_B, ADMIN_JWT_SECRET: REAL_C }), 'student');
      const text = warn.mock.calls.map(c => String(c[0])).join('\n');
      expect(text).toMatch(/admin function holds SESSION_JWT_SECRET/);
      expect(text).toMatch(/student function holds ADMIN_JWT_SECRET/);
      expect(text).not.toContain(REAL_A);
      expect(text).not.toContain(REAL_C);
    } finally { warn.mockRestore(); }
  });

  it('the combined app refuses to start inside a Lambda, and each side refuses the wrong routes', () => {
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'x';
    try {
      expect(() => api.buildApp('all', { student: api.mountStudentRoutes, admin: api.mountAdminRoutes })).toThrowError(/local development and tests only/);
    } finally { delete process.env.AWS_LAMBDA_FUNCTION_NAME; }
    expect(() => api.buildApp('student', { student: api.mountStudentRoutes, admin: api.mountAdminRoutes })).toThrowError(/wrong routes/);
    expect(() => api.buildApp('admin', { student: api.mountStudentRoutes })).toThrowError(/wrong routes/);
  });
});

describe('what each function answers', () => {
  it('the student function has nothing under /admin, and no authoring route', async () => {
    for (const [method, p] of [['POST', '/admin/auth/login'], ['GET', '/admin/health'], ['GET', '/admin/sessions'],
        ['GET', '/admin/grades/pending'], ['POST', '/admin/grades/retry-pending'], ['GET', '/admin/recipe'], ['POST', '/admin/recipe'],
        ['POST', '/recipe'], ['GET', '/recipe'], ['GET', '/recipe/m1/list'], ['POST', '/recipe/m1/preview-checkin']] as const) {
      // A valid STUDENT token, so a 404 means the route is not there (not that the token was refused).
      const r = await fetch(studentBase + p, { method, headers: { Authorization: `Bearer ${await studentToken()}` } });
      expect(r.status, `${method} ${p}`).toBe(404);
    }
  });

  it('the student function still answers its own routes', async () => {
    expect((await get(studentBase, '/health')).status).toBe(200);
    for (const p of ['/session/x', '/assessment/x', '/recipe/m1', '/sim/instance', '/test-activity/pass']) {
      expect((await get(studentBase, p)).status, p).toBe(401);          // exists, wants a student token
    }
    expect((await get(studentBase, '/.well-known/jwks.json')).status).not.toBe(404);
    expect((await fetch(studentBase + '/lti/launch', { method: 'POST' })).status).not.toBe(404);
  });

  it('the admin function answers nothing of the launch, the key address or the student API', async () => {
    for (const [method, p] of [['POST', '/lti/launch'], ['GET', '/lti/oidc/login'], ['GET', '/.well-known/jwks.json'],
        ['GET', '/session/x'], ['GET', '/assessment/x'], ['GET', '/recipe/m1'], ['GET', '/sim/instance'],
        ['POST', '/test-activity/pass'], ['GET', '/dev/modules']] as const) {
      const r = await fetch(adminBase + p, { method, headers: { Authorization: `Bearer ${await studentToken()}` } });
      expect(r.status, `${method} ${p}`).toBe(404);
    }
    expect((await get(adminBase, '/health')).status).toBe(200);
  });

  it('the admin function signs a person in (local-development sign-in here; Cognito is tested in adminAccounts), and the token it issues is an admin token only', async () => {
    const post = (p: string, body: object) => fetch(adminBase + p, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const login = await post('/admin/auth/dev', { email: 'Author@Cap.local ' });
    expect(login.status).toBe(200);
    const { token, roles, email } = await login.json() as any;
    expect(email).toBe('author@cap.local');
    expect(roles).toEqual(['author']);
    await expect(api.verifyAdminToken(token)).resolves.toMatchObject({ email: 'author@cap.local' });
    await expect(api.verifySessionToken(token)).rejects.toThrow();
    // The old shared-passkey route is gone.
    expect((await post('/admin/auth/login', { passkey: 'cap-team-2026' })).status).toBe(401);
  });

  it('admin routes want an admin token: none, a student token and a student-secret forgery all get 401', async () => {
    const forged = await new SignJWT({ sessionId: 'admin_x', tempUserId: 'admin@cap.local', moduleId: '', currentPhase: 0, email: 'admin@cap.local' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('cap').setAudience('cap-admin').setSubject('admin@cap.local')
      .setExpirationTime('1h').sign(secretKey('dev-secret-change-me'));
    for (const base of [adminBase, combinedBase]) {
      for (const p of ['/admin/recipe', '/admin/sessions', '/admin/grades/pending']) {
        expect((await get(base, p)).status, `${p} none`).toBe(401);
        expect((await get(base, p, await studentToken())).status, `${p} student`).toBe(401);
        expect((await get(base, p, forged)).status, `${p} forged`).toBe(401);
      }
    }
  });

  it('an admin token opens the admin routes its role allows, and no more', async () => {
    for (const base of [adminBase, combinedBase]) {
      expect((await get(base, '/admin/recipe', await adminToken('author'))).status).toBe(200);
      expect((await get(base, '/admin/recipe', await adminToken('admin'))).status).toBe(403);   // admin is platform-only
      expect((await get(base, '/admin/recipe', await adminToken('instructor'))).status).toBe(403);
      expect((await get(base, '/admin/grades/pending', await adminToken('author'))).status).toBe(403);
      expect((await get(base, '/admin/grades/pending', await adminToken('admin'))).status).toBe(200);
      // Saving a recipe is for authors only.
      const post = async (role: 'author' | 'admin' | 'instructor' | 'researcher') => (await fetch(base + '/admin/recipe', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await adminToken(role)}` }, body: '{}' })).status;
      expect(await post('instructor')).toBe(403);
      expect(await post('researcher')).toBe(403);
      expect(await post('admin')).toBe(403);
      expect(await post('author')).not.toBe(403);
      expect(await post('author')).not.toBe(401);
    }
  });

  it('an admin token does not open the student routes, and a student token does not open admin ones', async () => {
    for (const base of [studentBase, combinedBase]) {
      for (const p of ['/session/x', '/assessment/x', '/recipe/m1', '/sim/instance']) {
        expect((await get(base, p, await adminToken())).status, `${p} with an admin token`).toBe(401);
      }
    }
  });
});

describe('what each function says it cannot start without', () => {
  const invoke = async (mod: string) => {
    loader.calls.length = 0;
    const { handler } = await import(mod);
    try { await handler({}, {}); } catch { /* the event is not a real request; only the load step matters here */ }
    return loader.calls[0];
  };

  it('the student handler asks for the student defaults', async () => {
    const opts = await invoke('../lambda/handler');
    expect(opts?.required).toBeUndefined();
  });

  it('the admin handler requires ADMIN_JWT_SECRET and nothing of the student pair', async () => {
    const opts = await invoke('../lambda/adminHandler');
    expect([...opts.required]).toEqual(['ADMIN_JWT_SECRET']);
  });

  it('the loader accepts a deployed admin function with only its own secret, and refuses one without it', async () => {
    const actual = await vi.importActual<typeof import('../config/secretsManager')>('../config/secretsManager');
    const client = (values: object) => ({ send: async () => ({ SecretString: JSON.stringify(values) }) });
    const mkEnv = () => ({ USE_LOCAL_DB: 'false', APP_SECRETS_ID: 'cap/prod/admin' }) as NodeJS.ProcessEnv;
    const spies = (['log', 'warn', 'error'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      await expect(actual.loadSecretsIntoEnv({
        env: mkEnv(), client: client({ ADMIN_JWT_SECRET: REAL_C }), required: actual.ADMIN_REQUIRED_SECRET_KEYS,
      })).resolves.toBeTruthy();
      await expect(actual.loadSecretsIntoEnv({
        env: mkEnv(), client: client({ ADMIN_PASSKEY: 'a passkey' }), required: actual.ADMIN_REQUIRED_SECRET_KEYS,
      })).rejects.toThrow(/ADMIN_JWT_SECRET/);
      // With the student default, the same admin-only secret would have been refused.
      await expect(actual.loadSecretsIntoEnv({ env: mkEnv(), client: client({ ADMIN_JWT_SECRET: REAL_C }) }))
        .rejects.toThrow(/SESSION_JWT_SECRET/);
    } finally { spies.forEach(s => s.mockRestore()); }
  });
  it('the admin function can hold the Canvas key too: two secrets, each name from the one that has it, and no warning', async () => {
    // Manual "retry all pending grades" signs with LTI_PRIVATE_KEY, so the admin function is
    // pointed at its own secret AND the Canvas-key secret (decision note section 3).
    const actual = await vi.importActual<typeof import('../config/secretsManager')>('../config/secretsManager');
    const PEM = '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n';
    const byName: Record<string, object> = {
      'cap/prod/admin': { ADMIN_JWT_SECRET: REAL_C, ADMIN_PASSKEY: 'a passkey' },
      'cap/lti-dev':    { LTI_PRIVATE_KEY: PEM },
    };
    const client = { send: async (cmd: any) => ({ SecretString: JSON.stringify(byName[cmd.input.SecretId]) }) };
    const env = { USE_LOCAL_DB: 'false', APP_SECRETS_ID: 'cap/prod/admin,cap/lti-dev' } as NodeJS.ProcessEnv;
    const spies = (['log', 'warn', 'error'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      await actual.loadSecretsIntoEnv({ env, client: client as any, required: actual.ADMIN_REQUIRED_SECRET_KEYS });
      expect(env.ADMIN_JWT_SECRET).toBe(REAL_C);
      expect(env.LTI_PRIVATE_KEY).toBe(PEM);
      expect(env.SESSION_JWT_SECRET).toBeUndefined();          // still no student secret
      spies.forEach(s => s.mockClear());
      api.assertProductionSecrets({ ...env, USE_LOCAL_DB: 'false' } as NodeJS.ProcessEnv, 'admin');
      expect((console.warn as any).mock.calls.flat().join(' ')).not.toMatch(/LTI_PRIVATE_KEY|Canvas/);
    } finally { spies.forEach(s => s.mockRestore()); }
  });
});

describe('separate bundles', () => {
  const inputs = async (entry: string) => {
    const result = await esbuild.build({
      entryPoints: [path.join(__dirname, '..', 'lambda', entry)], bundle: true, write: false, metafile: true,
      platform: 'node', logLevel: 'silent', outfile: 'out.js',
    });
    return Object.keys(result.metafile!.inputs).map(p => p.replace(/\\/g, '/'));
  };

  it('the student bundle has no admin code', async () => {
    const files = await inputs('handler.ts');
    expect(files.some(f => f.endsWith('src/studentRoutes.ts'))).toBe(true);        // control: it does bundle itself
    const admin = files.filter(f => /src\/(routes\/admin|adminRoutes|adminApp|services\/admin\/|middleware\/adminAuth|services\/identity\/adminToken|db\/adminUserDb|services\/identity\/cognito)/.test(f));
    expect(admin).toEqual([]);
  }, 60_000);

  it('the admin bundle has no launch or student-API code', async () => {
    const files = await inputs('adminHandler.ts');
    expect(files.some(f => f.endsWith('src/adminRoutes.ts'))).toBe(true);          // control
    const student = files.filter(f => /src\/(studentRoutes|studentApp|routes\/(lti|session|assessment|sim|testActivity|dev)|services\/lti\/ltiService|services\/sim\/|middleware\/auth\.ts|services\/identity\/sessionToken)/.test(f));
    expect(student).toEqual([]);
  }, 60_000);
});

// The developer launchpad ("test harness": the simulated Canvas page with test students) starts
// sessions without a Canvas launch. Dev turns it on with ENABLE_DEV_ROUTES=true; production must not
// (pre-launch review list row 52, security review 5.12).
describe('the developer launchpad', () => {
  const launch = '/dev/launch?moduleId=demo-sales-process&persona=alex';

  it('is absent from a production student function unless ENABLE_DEV_ROUTES=true', async () => {
    expect(process.env.NODE_ENV).toBe('production');
    expect(process.env.ENABLE_DEV_ROUTES).toBeUndefined();
    for (const p of ['/dev/modules', launch]) {
      const r = await fetch(studentBase + p, { redirect: 'manual' });
      expect(r.status, p).toBe(404);
    }
  });

});
