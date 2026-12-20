/**
 * adminAccounts.test.ts — individual accounts, emailed sign-in codes, and account management.
 *
 * Guarantees:
 *   1. "Send me a code" answers the same for an address with an account and one without, and
 *      sends mail only for an active account.
 *   2. A code works once, within ten minutes, with at most five tries; only a keyed hash is
 *      stored; nothing about a code reaches a route's answer.
 *   3. A resend inside a minute is ignored; a failed send leaves no usable code.
 *   4. Sign-in email must be configured: a deployed function without it answers 503 for everyone,
 *      and the "log" mailer (which prints codes) is never usable on a deployed function.
 *   5. Admins manage accounts: create, change roles, disable; never remove the last active admin;
 *      nobody else can.
 *
 * Ephemeral port, local JSON store, a recording mailer, no AWS.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';

process.env.USE_LOCAL_DB      = 'true';
process.env.NODE_ENV          = 'production';
process.env.CAP_LOCAL_DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-accounts-test-')), 'db.json');

let svc: typeof import('../services/admin/accountService');
let mailerMod: typeof import('../services/email/mailer');
let db: typeof import('../db/adminUserDb')['adminUserDb'];
let issueAdminToken: (email: string) => Promise<string>;
let server: Server;
let base = '';

const inbox: { to: string; subject: string; text: string }[] = [];
const recorder: import('../services/email/mailer').Mailer = {
  configured: () => true,
  send: async m => { inbox.push(m); },
};
const lastCode = (to: string) => {
  const mail = [...inbox].reverse().find(m => m.to === to);
  return /is (\d{6})\./.exec(mail?.text ?? '')?.[1] ?? '';
};
const mk = (email: string, roles: any[] = ['instructor'], active = true) =>
  db.create({ email, roles, active, createdAt: new Date().toISOString(), createdBy: 'test' });

const send = (p: string, method: string, body: object | undefined, token?: string) => fetch(base + p, {
  method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

beforeAll(async () => {
  const { app } = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  seedLocalStore();
  svc = await import('../services/admin/accountService');
  mailerMod = await import('../services/email/mailer');
  ({ adminUserDb: db } = await import('../db/adminUserDb'));
  ({ issueAdminToken } = await import('../services/identity/adminToken'));
  mailerMod.setMailerForTests(recorder);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => { server?.close(); mailerMod.setMailerForTests(null); });
afterEach(() => { inbox.length = 0; });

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

describe('asking for a code', () => {
  it('answers the same for an unknown address as for a real one, and mails only the real one', async () => {
    await mk('real@cap.test');
    const a = await send('/admin/auth/request-code', 'POST', { email: 'real@cap.test' });
    const b = await send('/admin/auth/request-code', 'POST', { email: 'nobody@cap.test' });
    const c = await send('/admin/auth/request-code', 'POST', { email: 'not an address' });
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(await a.json()).toEqual(await b.json());
    expect(inbox.map(m => m.to)).toEqual(['real@cap.test']);
    expect(inbox[0].text).toMatch(/\b\d{6}\b/);
    expect(inbox[0].text).not.toMatch(/http/);                  // a typed code, no link to phish
  });

  it('sends nothing to a disabled account', async () => {
    await mk('gone@cap.test', ['author'], false);
    await send('/admin/auth/request-code', 'POST', { email: 'gone@cap.test' });
    expect(inbox).toHaveLength(0);
  });

  it('stores only a keyed hash of the code, never the code', async () => {
    await mk('hashed@cap.test');
    await svc.requestSignInCode('hashed@cap.test', recorder);
    const code = lastCode('hashed@cap.test');
    const rec = await db.get('hashed@cap.test') as any;
    expect(rec.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rec)).not.toContain(code);
    expect(rec.codeHash).not.toBe(code);
  });

  it('ignores a second request inside a minute, and sends again after it', async () => {
    await mk('eager@cap.test');
    const t0 = 1_000_000;
    await svc.requestSignInCode('eager@cap.test', recorder, t0);
    await svc.requestSignInCode('eager@cap.test', recorder, t0 + 30_000);
    expect(inbox).toHaveLength(1);
    await svc.requestSignInCode('eager@cap.test', recorder, t0 + 61_000);
    expect(inbox).toHaveLength(2);
  });

  it('leaves no usable code when the mail could not be sent, and still answers as usual', async () => {
    await mk('unlucky@cap.test');
    const failing = { configured: () => true, send: async () => { throw new Error('SES said no'); } };
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try { await svc.requestSignInCode('unlucky@cap.test', failing); } finally { spy.mockRestore(); err.mockRestore(); }
    const rec = await db.get('unlucky@cap.test') as any;
    expect(rec.codeHash).toBeUndefined();
    expect(await svc.verifySignInCode('unlucky@cap.test', '000000')).toBeNull();
  });

  it('answers 503 to everyone, known or not, when sign-in email is not configured', async () => {
    await mk('known503@cap.test');
    mailerMod.setMailerForTests({ configured: () => false, send: async () => { throw new Error('no'); } });
    const quiet = vi.spyOn(console, 'log').mockImplementation(() => {});
    const quietErr = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const email of ['known503@cap.test', 'nobody@cap.test']) {
        const r = await send('/admin/auth/request-code', 'POST', { email });
        expect(r.status).toBe(503);
        expect(((await r.json()) as any).error.code).toBe('ADMIN_NOT_CONFIGURED');
      }
    } finally { mailerMod.setMailerForTests(recorder); quiet.mockRestore(); quietErr.mockRestore(); }
  });
});

describe('the mailer', () => {
  const env = (e: Record<string, string>) => e as NodeJS.ProcessEnv;
  it('is usable on a deployed function only through SES with a sender', () => {
    expect(mailerMod.createMailer(env({ USE_LOCAL_DB: 'false', EMAIL_FROM: 'CAP <noreply@example.org>' })).configured()).toBe(true);
    expect(mailerMod.createMailer(env({ USE_LOCAL_DB: 'false' })).configured()).toBe(false);          // no sender
    expect(mailerMod.createMailer(env({ USE_LOCAL_DB: 'false', EMAIL_MODE: 'ses' })).configured()).toBe(false);
  });

  it('never uses the console mailer on a deployed function, because it would print codes to the logs', async () => {
    const m = mailerMod.createMailer(env({ USE_LOCAL_DB: 'false', EMAIL_MODE: 'log', EMAIL_FROM: 'x@example.org' }));
    expect(m.configured()).toBe(false);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await expect(m.send({ to: 'a@b.org', subject: 's', text: 'code 123456' })).rejects.toThrow();
      expect(log).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it('writes to the console in local development by default', async () => {
    const m = mailerMod.createMailer(env({ USE_LOCAL_DB: 'true' }));
    expect(m.configured()).toBe(true);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try { await m.send({ to: 'a@b.org', subject: 's', text: 'code 123456' }); expect(log).toHaveBeenCalled(); }
    finally { log.mockRestore(); }
  });
});

describe('using a code', () => {
  const quiet = () => [vi.spyOn(console, 'log').mockImplementation(() => {}), vi.spyOn(console, 'warn').mockImplementation(() => {})];

  it('signs the person in once, and a second use of the same code fails', async () => {
    await mk('once@cap.test', ['researcher', 'author']);
    await svc.requestSignInCode('once@cap.test', recorder);
    const code = lastCode('once@cap.test');
    const first = await send('/admin/auth/verify-code', 'POST', { email: ' ONCE@cap.test', code: ` ${code.slice(0, 3)} ${code.slice(3)} ` });
    expect(first.status).toBe(200);
    const body = await first.json() as any;
    expect(body.roles).toEqual(['researcher', 'author']);
    expect(Object.keys(body).sort()).toEqual(['email', 'roles', 'token']);
    expect((await send('/admin/auth/verify-code', 'POST', { email: 'once@cap.test', code })).status).toBe(401);
    expect(((await db.get('once@cap.test')) as any).lastSignInAt).toBeTruthy();
  });

  it('refuses a wrong code, an unknown address and a malformed code with the same answer', async () => {
    await mk('wrong@cap.test');
    await svc.requestSignInCode('wrong@cap.test', recorder);
    const spies = quiet();
    try {
      const answers = [];
      for (const [email, code] of [['wrong@cap.test', '000000'], ['nobody@cap.test', '123456'], ['wrong@cap.test', 'abcdef'], ['wrong@cap.test', ''], ['wrong@cap.test', undefined]]) {
        const r = await send('/admin/auth/verify-code', 'POST', { email, code });
        answers.push([r.status, JSON.stringify(await r.json())]);
      }
      expect(new Set(answers.map(a => a[0]))).toEqual(new Set([401]));
      expect(new Set(answers.map(a => a[1])).size).toBe(1);
    } finally { spies.forEach(s => s.mockRestore()); }
  });

  it('stops accepting a code after five wrong tries, even the right one', async () => {
    await mk('tries@cap.test');
    await svc.requestSignInCode('tries@cap.test', recorder);
    const code = lastCode('tries@cap.test');
    const wrong = code === '111111' ? '222222' : '111111';
    const spies = quiet();
    try {
      for (let i = 0; i < 5; i++) expect(await svc.verifySignInCode('tries@cap.test', wrong)).toBeNull();
      expect(await svc.verifySignInCode('tries@cap.test', code)).toBeNull();
    } finally { spies.forEach(s => s.mockRestore()); }
    expect(((await db.get('tries@cap.test')) as any).codeHash).toBeUndefined();
  });

  it('refuses a code whose tries are already used up, even if clearing it failed (a crash between the two steps)', async () => {
    await mk('stuck@cap.test');
    await svc.requestSignInCode('stuck@cap.test', recorder);
    const code = lastCode('stuck@cap.test');
    await db.update('stuck@cap.test', { set: { codeAttempts: svc.CODE_MAX_TRIES } });
    const spies = quiet();
    try { expect(await svc.verifySignInCode('stuck@cap.test', code)).toBeNull(); } finally { spies.forEach(s => s.mockRestore()); }
  });

  it('four wrong tries do not spoil the right code', async () => {
    await mk('fourth@cap.test');
    await svc.requestSignInCode('fourth@cap.test', recorder);
    const code = lastCode('fourth@cap.test');
    const wrong = code === '111111' ? '222222' : '111111';
    const spies = quiet();
    try {
      for (let i = 0; i < 4; i++) await svc.verifySignInCode('fourth@cap.test', wrong);
      expect(await svc.verifySignInCode('fourth@cap.test', code)).not.toBeNull();
    } finally { spies.forEach(s => s.mockRestore()); }
  });

  it('expires after ten minutes', async () => {
    await mk('late@cap.test');
    const t0 = 5_000_000;
    await svc.requestSignInCode('late@cap.test', recorder, t0);
    const code = lastCode('late@cap.test');
    const spies = quiet();
    try {
      expect(await svc.verifySignInCode('late@cap.test', code, t0 + svc.CODE_TTL_MS + 1)).toBeNull();
      await svc.requestSignInCode('late@cap.test', recorder, t0 + svc.CODE_TTL_MS + 70_000);
      const fresh = lastCode('late@cap.test');
      expect(await svc.verifySignInCode('late@cap.test', fresh, t0 + svc.CODE_TTL_MS + 71_000)).not.toBeNull();
    } finally { spies.forEach(s => s.mockRestore()); }
  });

  it('a newer code replaces the older one', async () => {
    await mk('newer@cap.test');
    const t0 = 9_000_000;
    await svc.requestSignInCode('newer@cap.test', recorder, t0);
    const first = lastCode('newer@cap.test');
    await svc.requestSignInCode('newer@cap.test', recorder, t0 + 61_000);
    const second = lastCode('newer@cap.test');
    const spies = quiet();
    try {
      if (first !== second) expect(await svc.verifySignInCode('newer@cap.test', first, t0 + 62_000)).toBeNull();
      expect(await svc.verifySignInCode('newer@cap.test', second, t0 + 63_000)).not.toBeNull();
    } finally { spies.forEach(s => s.mockRestore()); }
  });

  it('a disabled account cannot use a code issued before it was disabled', async () => {
    await mk('fired@cap.test');
    await svc.requestSignInCode('fired@cap.test', recorder);
    const code = lastCode('fired@cap.test');
    await db.update('fired@cap.test', { set: { active: false } });
    const spies = quiet();
    try { expect(await svc.verifySignInCode('fired@cap.test', code)).toBeNull(); } finally { spies.forEach(s => s.mockRestore()); }
  });

  it('two requests spending the same code at once: exactly one signs in', async () => {
    await mk('race@cap.test');
    await svc.requestSignInCode('race@cap.test', recorder);
    const code = lastCode('race@cap.test');
    const spies = quiet();
    try {
      const results = await Promise.all([svc.verifySignInCode('race@cap.test', code), svc.verifySignInCode('race@cap.test', code)]);
      expect(results.filter(Boolean)).toHaveLength(1);
    } finally { spies.forEach(s => s.mockRestore()); }
  });
});

describe('managing accounts', () => {
  const adminTok = () => issueAdminToken('cap@cap.local');          // seeded: holds all four roles
  const as = async (email: string) => issueAdminToken(email);
  const body = async (r: Response) => await r.json() as any;

  it('lists accounts without any sign-in code field, even while a code is pending', async () => {
    await mk('listed@cap.test');
    await svc.requestSignInCode('listed@cap.test', recorder);
    const r = await send('/admin/accounts', 'GET', undefined, await adminTok());
    expect(r.status).toBe(200);
    const text = JSON.stringify(await r.json());
    expect(text).toContain('listed@cap.test');
    expect(text).not.toMatch(/code/i);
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

  it('disabling an account cancels the code it had pending', async () => {
    await mk('pending@cap.test');
    await svc.requestSignInCode('pending@cap.test', recorder);
    await send('/admin/accounts/pending%40cap.test', 'PUT', { active: false }, await adminTok());
    expect(((await db.get('pending@cap.test')) as any).codeHash).toBeUndefined();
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
