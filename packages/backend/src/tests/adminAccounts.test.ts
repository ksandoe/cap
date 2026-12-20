/**
 * adminAccounts.test.ts — who may sign in (Cognito proves identity, accounts decide access) and
 * account management.
 *
 * Guarantees:
 *   1. A Cognito ID token is accepted only when it is RS256-signed by THIS pool's keys, issued by
 *      this pool for this app client, an ID token (not access), unexpired, with a verified email.
 *   2. A verified Cognito identity with no account gets nothing (403 NO_ACCOUNT); a disabled
 *      account gets nothing (403 ACCOUNT_INACTIVE); an active account gets a CAP admin token.
 *   3. The email in the token is matched case-insensitively; the token CAP issues names the email.
 *   4. Without Cognito settings a deployed function answers 503; local-development sign-in is 404
 *      anywhere that is not local development.
 *   5. Admins manage accounts: create, change roles, disable; never remove the last active admin;
 *      nobody else can.
 *
 * Ephemeral port, local JSON store, generated signing keys, no AWS.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet } from 'jose';

process.env.USE_LOCAL_DB      = 'true';
process.env.NODE_ENV          = 'production';
process.env.CAP_LOCAL_DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-accounts-test-')), 'db.json');

type Key = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
const POOL   = 'us-east-1_TestPool1';
const CLIENT = 'test-client-id';
const ISSUER = `https://cognito-idp.us-east-1.amazonaws.com/${POOL}`;
const COGNITO_ENV = { COGNITO_USER_POOL_ID: POOL, COGNITO_CLIENT_ID: CLIENT, COGNITO_DOMAIN: 'https://sign-in.example.test' };

let svc: typeof import('../services/admin/accountService');
let cognito: typeof import('../services/identity/cognito');
let db: typeof import('../db/adminUserDb')['adminUserDb'];
let issueAdminToken: (email: string) => Promise<string>;
let verifyAdminToken: (t: string) => Promise<any>;
let server: Server;
let base = '';
let privateKey: Key;
let foreignKey: Key;

const mk = (email: string, roles: any[] = ['instructor'], active = true) =>
  db.create({ email, roles, active, createdAt: new Date().toISOString(), createdBy: 'test' });

const send = (p: string, method: string, body: object | undefined, token?: string) => fetch(base + p, {
  method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

/** An ID token as Cognito would sign it, with any claim overridden or removed (undefined). */
async function idToken(claims: Record<string, unknown> = {}, opts: { key?: Key; alg?: string; exp?: string } = {}) {
  const all: Record<string, unknown> = { token_use: 'id', email: 'person@cap.test', email_verified: true, ...claims };
  for (const k of Object.keys(all)) if (all[k] === undefined) delete all[k];
  return new SignJWT(all)
    .setProtectedHeader({ alg: opts.alg ?? 'RS256', kid: 'k1' })
    .setIssuer(ISSUER).setAudience(CLIENT).setSubject('sub-1')
    .setIssuedAt().setExpirationTime(opts.exp ?? '5m')
    .sign(opts.key ?? privateKey);
}
const cfg = () => cognito.cognitoConfig(COGNITO_ENV)!;

beforeAll(async () => {
  const { app } = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  seedLocalStore();
  svc = await import('../services/admin/accountService');
  cognito = await import('../services/identity/cognito');
  ({ adminUserDb: db } = await import('../db/adminUserDb'));
  ({ issueAdminToken, verifyAdminToken } = await import('../services/identity/adminToken'));

  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  foreignKey = (await generateKeyPair('RS256')).privateKey;
  cognito.setKeyResolverForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] }));

  Object.assign(process.env, COGNITO_ENV);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => {
  server?.close();
  cognito.setKeyResolverForTests(null);
  for (const k of Object.keys(COGNITO_ENV)) delete process.env[k];
});

describe('addresses and roles', () => {
  it('normalizes an address and refuses things that are not one', () => {
    expect(svc.normalizeEmail('  Kent@Example.ORG ')).toBe('kent@example.org');
    for (const bad of ['', 'kent', 'kent@', '@x.org', 'a b@x.org', 'a@x', 'a@b@c.org', 'a@x.org,b@x.org', 5, null, undefined]) {
      expect(svc.normalizeEmail(bad as any), String(bad)).toBeNull();
    }
  });

  it('accepts a non-empty list of the four roles, in a fixed order, without repeats', () => {
    expect(svc.parseRoles(['researcher', 'admin', 'admin'])).toEqual(['admin', 'researcher']);
    expect(svc.parseRoles(['author', 'instructor', 'researcher', 'admin'])).toEqual(['admin', 'instructor', 'researcher', 'author']);
    for (const bad of [[], 'admin', ['superuser'], ['admin', 'root'], [1], null, undefined]) {
      expect(svc.parseRoles(bad as any), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('the Cognito settings', () => {
  it('reads the three settings, takes the region from the pool id, and tolerates a trailing slash', () => {
    expect(cognito.cognitoConfig({ ...COGNITO_ENV, COGNITO_DOMAIN: 'https://sign-in.example.test/' })).toEqual({
      region: 'us-east-1', poolId: POOL, clientId: CLIENT, domain: 'https://sign-in.example.test' });
  });
  it('is null when any is missing or malformed (so sign-in is refused, not guessed)', () => {
    expect(cognito.cognitoConfig({})).toBeNull();
    for (const k of Object.keys(COGNITO_ENV)) expect(cognito.cognitoConfig({ ...COGNITO_ENV, [k]: '' }), k).toBeNull();
    expect(cognito.cognitoConfig({ ...COGNITO_ENV, COGNITO_USER_POOL_ID: 'nounderscore' })).toBeNull();
    expect(cognito.cognitoConfig({ ...COGNITO_ENV, COGNITO_DOMAIN: 'http://insecure.example.test' })).toBeNull();
    expect(cognito.cognitoConfig({ ...COGNITO_ENV, COGNITO_DOMAIN: 'https://x.example.test/path' })).toBeNull();
  });
});

describe('checking a Cognito ID token', () => {
  const refused = async (token: string) => { await expect(cognito.verifyCognitoIdToken(token, cfg())).rejects.toThrow(); };

  it('accepts a good ID token and returns the email and subject', async () => {
    await expect(cognito.verifyCognitoIdToken(await idToken(), cfg())).resolves.toEqual({ email: 'person@cap.test', sub: 'sub-1' });
  });
  it('refuses a token signed with some other key', async () => { await refused(await idToken({}, { key: foreignKey })); });
  it('refuses an expired token', async () => { await refused(await idToken({}, { exp: '-1m' })); });
  it('refuses a token from another pool', async () => {
    const t = await new SignJWT({ token_use: 'id', email: 'a@cap.test', email_verified: true })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer('https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Other')
      .setSubject('sub-1').setAudience(CLIENT).setExpirationTime('5m').sign(privateKey);
    await refused(t);
  });
  it('refuses a token for another app client', async () => {
    const t = await new SignJWT({ token_use: 'id', email: 'a@cap.test', email_verified: true })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(ISSUER).setAudience('someone-elses-client').setSubject('sub-1')
      .setExpirationTime('5m').sign(privateKey);
    await refused(t);
  });
  it('refuses an access token (token_use "access"), a token with no token_use, and an unverified email', async () => {
    await refused(await idToken({ token_use: 'access' }));
    await refused(await idToken({ token_use: undefined }));
    await refused(await idToken({ email_verified: false }));
    await refused(await idToken({ email_verified: 'true' }));
    await refused(await idToken({ email_verified: undefined }));
  });
  it('refuses a token that names no email address', async () => {
    await refused(await idToken({ email: undefined }));
    await refused(await idToken({ email: '' }));
  });
  it('refuses a token that names a weaker algorithm: HS256 (even keyed with the public pool id) and "none"', async () => {
    const hs = await new SignJWT({ token_use: 'id', email: 'a@cap.test', email_verified: true })
      .setProtectedHeader({ alg: 'HS256', kid: 'k1' }).setIssuer(ISSUER).setAudience(CLIENT).setExpirationTime('5m')
      .sign(new TextEncoder().encode(POOL));
    await refused(hs);
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    await refused(`${b64({ alg: 'none' })}.${b64({ iss: ISSUER, aud: CLIENT, token_use: 'id', email: 'a@cap.test', email_verified: true, exp: 9999999999 })}.`);
  });
  it('refuses garbage', async () => { await refused('not.a.token'); await refused(''); });
});

describe('signing in with a Cognito token', () => {
  const signIn = (idTok: unknown) => send('/admin/auth/cognito', 'POST', { idToken: idTok });
  const code = async (r: Response) => ((await r.json()) as any).error?.code;

  it('signs in a person with an active account: a CAP admin token naming the email, and the roles', async () => {
    await mk('person@cap.test', ['instructor', 'author']);
    const r = await signIn(await idToken());
    expect(r.status).toBe(200);
    const { token, email, roles } = await r.json() as any;
    expect(email).toBe('person@cap.test');
    expect(roles).toEqual(['instructor', 'author']);
    await expect(verifyAdminToken(token)).resolves.toMatchObject({ email: 'person@cap.test' });
    expect(typeof ((await db.get('person@cap.test')) as any).lastSignInAt).toBe('string');
  });

  it('matches the address without regard to case', async () => {
    await mk('mixed@cap.test', ['author']);
    const r = await signIn(await idToken({ email: 'Mixed@Cap.TEST' }));
    expect(r.status).toBe(200);
    expect((await r.json() as any).email).toBe('mixed@cap.test');
  });

  it('a person Cognito knows but CAP does not gets nothing: 403 NO_ACCOUNT, and no account is created', async () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = await signIn(await idToken({ email: 'stranger@cap.test' }));
      expect(r.status).toBe(403);
      expect(await code(r)).toBe('NO_ACCOUNT');
    } finally { spy.mockRestore(); }
    expect(await db.get('stranger@cap.test')).toBeNull();
  });

  it('a disabled account gets nothing: 403 ACCOUNT_INACTIVE', async () => {
    await mk('off@cap.test', ['admin'], false);
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = await signIn(await idToken({ email: 'off@cap.test' }));
      expect(r.status).toBe(403);
      expect(await code(r)).toBe('ACCOUNT_INACTIVE');
    } finally { spy.mockRestore(); }
  });

  it('an unverifiable token is 401, whatever it is: forged, expired, wrong type, missing, not a string', async () => {
    await mk('forge@cap.test', ['author']);
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const bad of [await idToken({ email: 'forge@cap.test' }, { key: foreignKey }), await idToken({ email: 'forge@cap.test' }, { exp: '-1m' }),
          await idToken({ email: 'forge@cap.test', token_use: 'access' }), 'x', '', undefined, 5, { a: 1 }, 'a'.repeat(9000)]) {
        const r = await signIn(bad);
        expect(r.status, String(bad).slice(0, 20)).toBe(401);
        expect(await code(r)).toBe('INVALID_SIGN_IN');
      }
    } finally { spy.mockRestore(); }
  });

  it('answers 503 to everyone when Cognito is not configured on the function', async () => {
    const saved = { ...COGNITO_ENV };
    for (const k of Object.keys(saved)) delete process.env[k];
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await mk('p503@cap.test', ['author']);
      const r = await signIn(await idToken({ email: 'p503@cap.test' }));
      expect(r.status).toBe(503);
      expect(await code(r)).toBe('ADMIN_NOT_CONFIGURED');
    } finally { spy.mockRestore(); Object.assign(process.env, saved); }
  });

  it('tells the sign-in page how to sign in: Cognito when configured, otherwise "dev" locally, "unconfigured" when deployed', async () => {
    expect(await (await send('/admin/auth/config', 'GET', undefined)).json()).toEqual({ mode: 'cognito', domain: 'https://sign-in.example.test', clientId: CLIENT });
    const saved = { ...COGNITO_ENV };
    for (const k of Object.keys(saved)) delete process.env[k];
    try {
      expect(await (await send('/admin/auth/config', 'GET', undefined)).json()).toEqual({ mode: 'dev' });
      process.env.USE_LOCAL_DB = 'false';
      expect(await (await send('/admin/auth/config', 'GET', undefined)).json()).toEqual({ mode: 'unconfigured' });
    } finally { process.env.USE_LOCAL_DB = 'true'; Object.assign(process.env, saved); }
  });

  it('the local-development sign-in works locally and does not exist anywhere else', async () => {
    const ok = await send('/admin/auth/dev', 'POST', { email: 'Author@cap.local' });
    expect(ok.status).toBe(200);
    expect((await ok.json() as any).roles).toEqual(['author']);
    expect((await send('/admin/auth/dev', 'POST', { email: 'nobody@cap.local' })).status).toBe(403);
    process.env.USE_LOCAL_DB = 'false';
    try {
      const r = await send('/admin/auth/dev', 'POST', { email: 'admin@cap.local' });
      expect(r.status).toBe(404);
      expect(JSON.stringify(await r.json())).not.toMatch(/token/);
    } finally { process.env.USE_LOCAL_DB = 'true'; }
  });

  it('the old shared-passkey and emailed-code routes are gone', async () => {
    for (const p of ['/admin/auth/login', '/admin/auth/request-code', '/admin/auth/verify-code']) {
      expect([401, 404], p).toContain((await send(p, 'POST', { email: 'admin@cap.local', passkey: 'x', code: '1' })).status);
    }
  });
});

describe('managing accounts', () => {
  const adminTok = () => issueAdminToken('cap@cap.local');          // seeded: holds all four roles
  const as = async (email: string) => issueAdminToken(email);
  const body = async (r: Response) => await r.json() as any;

  it('lists accounts', async () => {
    await mk('listed@cap.test');
    const r = await send('/admin/accounts', 'GET', undefined, await adminTok());
    expect(r.status).toBe(200);
    expect(JSON.stringify(await r.json())).toContain('listed@cap.test');
  });

  it('creates an account, refuses a duplicate, a bad address and an empty or unknown role list', async () => {
    const tok = await adminTok();
    const ok = await send('/admin/accounts', 'POST', { email: ' New.Person@Cap.test ', roles: ['author', 'instructor'] }, tok);
    expect(ok.status).toBe(201);
    expect((await body(ok)).account).toMatchObject({ email: 'new.person@cap.test', roles: ['instructor', 'author'], active: true, createdBy: 'cap@cap.local' });
    expect((await send('/admin/accounts', 'POST', { email: 'new.person@cap.test', roles: ['author'] }, tok)).status).toBe(409);
    expect((await send('/admin/accounts', 'POST', { email: 'nope', roles: ['author'] }, tok)).status).toBe(400);
    expect((await send('/admin/accounts', 'POST', { email: 'x@cap.test', roles: [] }, tok)).status).toBe(400);
    expect((await send('/admin/accounts', 'POST', { email: 'x@cap.test', roles: ['root'] }, tok)).status).toBe(400);
    expect(await db.get('x@cap.test')).toBeNull();
  });

  it('changes roles and disables and re-enables, recording who did it', async () => {
    await mk('moving@cap.test', ['author']);
    const tok = await adminTok();
    const r1 = await send('/admin/accounts/moving%40cap.test', 'PUT', { roles: ['researcher', 'author'] }, tok);
    expect((await body(r1)).account).toMatchObject({ roles: ['researcher', 'author'], updatedBy: 'cap@cap.local' });
    const r2 = await send('/admin/accounts/moving%40cap.test', 'PUT', { active: false }, tok);
    expect((await body(r2)).account.active).toBe(false);
    expect((await send('/admin/accounts/moving%40cap.test', 'PUT', { active: true }, tok)).status).toBe(200);
    expect((await send('/admin/accounts/moving%40cap.test', 'PUT', { roles: [] }, tok)).status).toBe(400);
    expect((await send('/admin/accounts/moving%40cap.test', 'PUT', { active: 'no' }, tok)).status).toBe(400);
    expect((await send('/admin/accounts/moving%40cap.test', 'PUT', {}, tok)).status).toBe(400);
    expect((await send('/admin/accounts/ghost%40cap.test', 'PUT', { active: false }, tok)).status).toBe(404);
  });

  it('never removes the last active admin, by disabling or by taking the role away', async () => {
    const tok = await adminTok();
    // Seeded admins: cap@cap.local and admin@cap.local. Make cap@ the only one.
    expect((await send('/admin/accounts/admin%40cap.local', 'PUT', { active: false }, tok)).status).toBe(200);
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const a = await send('/admin/accounts/cap%40cap.local', 'PUT', { active: false }, tok);
      const b = await send('/admin/accounts/cap%40cap.local', 'PUT', { roles: ['instructor'] }, tok);
      expect([a.status, b.status]).toEqual([409, 409]);
      expect((await body(a)).error.code).toBe('LAST_ADMIN');
    } finally { spy.mockRestore(); }
    expect(((await db.get('cap@cap.local')) as any)).toMatchObject({ active: true });
    // With a second admin it is allowed again.
    expect((await send('/admin/accounts/admin%40cap.local', 'PUT', { active: true }, tok)).status).toBe(200);
    expect((await send('/admin/accounts/cap%40cap.local', 'PUT', { roles: ['instructor'] }, tok)).status).toBe(200);
    await send('/admin/accounts/cap%40cap.local', 'PUT', { roles: ['admin', 'instructor', 'researcher', 'author'] }, await as('admin@cap.local'));
  });

  it('only an admin may manage accounts: instructors, researchers and authors, singly or together, are refused', async () => {
    await mk('everyone-but-admin@cap.test', ['instructor', 'researcher', 'author']);
    for (const email of ['instructor@cap.local', 'researcher@cap.local', 'author@cap.local', 'everyone-but-admin@cap.test']) {
      const tok = await as(email);
      expect((await send('/admin/accounts', 'GET', undefined, tok)).status, email).toBe(403);
      expect((await send('/admin/accounts', 'POST', { email: 'z@cap.test', roles: ['author'] }, tok)).status, email).toBe(403);
      expect((await send('/admin/accounts/author%40cap.local', 'PUT', { roles: ['admin'] }, tok)).status, email).toBe(403);
    }
    expect(await db.get('z@cap.test')).toBeNull();
    expect(((await db.get('author@cap.local')) as any).roles).toEqual(['author']);
  });
});
