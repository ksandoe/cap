/**
 * adminRoles.test.ts — which roles may use which admin route.
 *
 * The admin app has four roles (admin, instructor, researcher, author). A person holds one or
 * more. No role implies another: `admin` runs the platform and does not, by itself, read student
 * transcripts, research data or author content.
 *
 * Guarantees:
 *   1. The MATRIX below is the whole truth: for every route and for a person holding each single
 *      role, the answer is 403 exactly when that role is not listed, and never 401/403 when it is.
 *   2. A route added to routes/admin.ts or routes/recipe.ts without a row here fails the test, so a
 *      new route can never be left open by being forgotten.
 *   3. A person holding several roles gets the union of what each allows, and nothing else.
 *   4. A person with no account, or a disabled one, gets nothing, even with a valid token; a role
 *      removed from an account stops working on the very next request, with the same token.
 *
 * Ephemeral port, local JSON store, no AWS.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';

process.env.USE_LOCAL_DB      = 'true';
process.env.NODE_ENV          = 'production';   // keeps the app from seeding the dev store itself
process.env.CAP_LOCAL_DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-roles-test-')), 'db.json');

type Role = 'admin' | 'instructor' | 'researcher' | 'author';
const ALL: Role[] = ['admin', 'instructor', 'researcher', 'author'];

// "METHOD /admin/path" -> the roles that may use it.
const MATRIX: Record<string, Role[]> = {
  // recipe authoring
  'GET /admin/recipe':                         ['author'],
  'POST /admin/recipe':                        ['author'],
  'POST /admin/recipe/:moduleId/preview-checkin': ['author'],
  'GET /admin/recipe/:moduleId':               ['author', 'instructor', 'researcher'],
  'GET /admin/recipe/:moduleId/list':          ['author'],
  // instructor
  'GET /admin/sessions':                       ['instructor'],
  'GET /admin/sessions/export':                ['instructor'],
  'GET /admin/sessions/:id/transcript':        ['instructor'],
  'POST /admin/sessions/:id/grant-retry':      ['instructor'],
  'POST /admin/sessions/:id/review':           ['instructor'],
  'GET /admin/module-config/:id':              ['instructor'],
  'POST /admin/module-config':                 ['instructor'],
  'GET /admin/bindings':                       ['instructor'],
  'POST /admin/bindings':                      ['instructor'],
  'GET /admin/surveys':                        ['author'],
  'POST /admin/surveys':                       ['author'],
  'POST /admin/bindings/unbind':               ['instructor'],
  'POST /admin/test-courses':                  ['admin'],
  // the Activities page (WP8 part B): instructor role only
  'GET /admin/activities':                     ['instructor'],
  'POST /admin/activities':                    ['instructor'],
  'GET /admin/activities/:id':                 ['instructor'],
  'PUT /admin/activities/:id':                 ['instructor'],
  'POST /admin/activities/:id/retire':         ['instructor'],
  'POST /admin/activities/:id/adopt':          ['instructor'],
  // de-identified evaluations
  'GET /admin/evaluations':                    ['instructor', 'researcher'],
  'GET /admin/evaluations/:id':                ['instructor', 'researcher'],
  // researcher
  'POST /admin/research/query':                ['researcher'],
  'POST /admin/research/export':               ['researcher'],
  'GET /admin/research/consent':               ['researcher'],
  // content roles
  'POST /admin/images':                        ['author', 'instructor', 'researcher'],
  // author
  'GET /admin/authoring/drafts':               ['author'],
  'POST /admin/authoring/drafts':              ['author'],
  'GET /admin/authoring/drafts/:id':           ['author'],
  'PUT /admin/authoring/drafts/:id':           ['author'],
  'DELETE /admin/authoring/drafts/:id':        ['author'],
  'POST /admin/authoring/drafts/:id/publish':  ['author'],
  'POST /admin/authoring/extract-text':        ['author'],
  'POST /admin/authoring/generate':            ['author'],
  // admin: the platform
  'GET /admin/platform':                       ['admin'],
  'PUT /admin/platform/rubric':                ['admin'],
  'DELETE /admin/platform/rubric':             ['admin'],
  'GET /admin/accounts':                       ['admin'],
  'POST /admin/accounts':                      ['admin'],
  'PUT /admin/accounts/:email':                ['admin'],
  'GET /admin/sap-pool/status':                ['admin'],
  'POST /admin/sap-pool/import':               ['admin'],
  'POST /admin/sap-pool/:username/release':    ['admin'],
  'POST /admin/audit-log/query':               ['admin'],
  'GET /admin/health':                         ['admin'],
  'GET /admin/irb-config/:id':                 ['admin'],
  'POST /admin/irb-config':                    ['admin'],
  'GET /admin/grades/pending':                 ['admin'],
  'POST /admin/grades/retry-pending':          ['admin'],
};

/** Routes open to every signed-in, active account, or to nobody signed in (sign-in itself). */
const NOT_ROLE_GATED = new Set(['GET /admin/me', 'GET /admin/auth/config', 'POST /admin/auth/cognito', 'POST /admin/auth/dev']);

const concrete = (p: string) => p.replace(':email', 'nobody@cap.local').replace(/:\w+/g, 'x1');

let server: Server;
let base = '';
let issueAdminToken: (email: string) => Promise<string>;
let db: typeof import('../db/adminUserDb')['adminUserDb'];

const call = (method: string, p: string, token?: string) => fetch(base + concrete(p), {
  method,
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  ...(method === 'GET' || method === 'DELETE' ? {} : { body: '{}' }),
});

/** True when the ROLE GATE (or sign-in) turned the request away. A handler may answer 403 for its own
 *  reasons (the research routes say IRB_NOT_APPROVED), and that is not a role refusal. */
async function turnedAway(method: string, p: string, token: string): Promise<boolean> {
  const r = await call(method, p, token);
  if (r.status === 401) return true;
  if (r.status !== 403) return false;
  const body = await r.json().catch(() => ({})) as any;
  return body?.error?.code === 'FORBIDDEN';
}

async function person(email: string, roles: Role[], active = true) {
  await db.create({ email, roles, active, createdAt: new Date().toISOString(), createdBy: 'test' });
  return issueAdminToken(email);
}

beforeAll(async () => {
  const { app } = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  seedLocalStore();
  ({ issueAdminToken } = await import('../services/identity/adminToken'));
  ({ adminUserDb: db } = await import('../db/adminUserDb'));
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => { server?.close(); });

const sourceRoutes = (): string[] => {
  const dir = path.resolve(__dirname, '../routes');
  const out: string[] = [];
  const scan = (file: string, router: string, prefix: string) => {
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const m of src.matchAll(new RegExp(`${router}\\.(get|post|put|delete)\\(\\s*'([^']+)'`, 'g'))) {
      out.push(`${m[1].toUpperCase()} ${prefix}${m[2] === '/' ? '' : m[2]}`);
    }
  };
  scan('admin.ts', 'adminRouter', '/admin');
  scan('recipe.ts', 'recipeAuthoringRouter', '/admin/recipe');
  return out.filter(r => !NOT_ROLE_GATED.has(r)).sort();
};

describe('the role matrix', () => {
  it('has a row for every admin route, and no row for a route that does not exist', () => {
    expect(Object.keys(MATRIX).sort()).toEqual(sourceRoutes());
  });

  it('only ever names real roles, and never lists admin on instructor, researcher or author routes', () => {
    for (const [route, roles] of Object.entries(MATRIX)) {
      for (const r of roles) expect(ALL).toContain(r);
      // The platform-only decision (2026-12-20): admin is on platform routes only. Marking a test
      // course (docs/decisions/2026-12-test-mode.md) is a platform setting.
      const platform = /^(GET|PUT|DELETE|POST) \/admin\/(platform|accounts|sap-pool|audit-log|health|irb-config|grades|test-courses)/.test(route);
      expect(roles.includes('admin'), route).toBe(platform);
    }
  });

  for (const role of ALL) {
    it(`a person holding only "${role}" gets exactly the routes listed for it`, async () => {
      const token = await person(`only-${role}@cap.test`, [role]);
      const wrong: string[] = [];
      for (const [route, roles] of Object.entries(MATRIX)) {
        const [method, p] = route.split(' ');
        const refused = await turnedAway(method, p, token);
        const allowed = roles.includes(role);
        if (allowed && refused) wrong.push(`${route} refused ${role}`);
        if (!allowed && !refused) wrong.push(`${route} did not refuse ${role}`);
      }
      expect(wrong).toEqual([]);
    });
  }

  it('a person holding several roles gets the union of them, and nothing more', async () => {
    const token = await person('two-roles@cap.test', ['instructor', 'researcher']);
    const wrong: string[] = [];
    for (const [route, roles] of Object.entries(MATRIX)) {
      const [method, p] = route.split(' ');
      const refused = await turnedAway(method, p, token);
      const allowed = roles.some(r => r === 'instructor' || r === 'researcher');
      if (allowed && refused) wrong.push(`${route} refused`);
      if (!allowed && !refused) wrong.push(`${route} did not refuse`);
    }
    expect(wrong).toEqual([]);
  });

  it('a person holding all four roles can reach every route', async () => {
    const token = await person('all-roles@cap.test', ALL);
    for (const [route] of Object.entries(MATRIX)) {
      const [method, p] = route.split(' ');
      expect(await turnedAway(method, p, token), route).toBe(false);
    }
  });
});

describe('accounts decide, not tokens', () => {
  it('a valid token for an address with no account gets nothing', async () => {
    const token = await issueAdminToken('stranger@cap.test');
    for (const p of ['/admin/me', '/admin/sessions', '/admin/accounts']) {
      const r = await call('GET', p, token);
      expect(r.status, p).toBe(401);
      expect((await r.json() as any).error.code).toBe('ACCOUNT_INACTIVE');
    }
  });

  it('a disabled account gets nothing, even with a token issued while it was active', async () => {
    const token = await person('leaver@cap.test', ['instructor']);
    expect(await turnedAway('GET', '/admin/sessions', token)).toBe(false);
    await db.update('leaver@cap.test', { set: { active: false } });
    expect((await call('GET', '/admin/sessions', token)).status).toBe(401);
    expect((await call('GET', '/admin/me', token)).status).toBe(401);
    await db.update('leaver@cap.test', { set: { active: true } });
    expect((await call('GET', '/admin/me', token)).status).toBe(200);
  });

  it('a role removed from an account stops working on the next request, with the same token', async () => {
    const token = await person('shifting@cap.test', ['instructor', 'researcher']);
    expect(await turnedAway('POST', '/admin/research/query', token)).toBe(false);
    await db.update('shifting@cap.test', { set: { roles: ['instructor'] } });
    expect(await turnedAway('POST', '/admin/research/query', token)).toBe(true);
    expect(await turnedAway('GET', '/admin/sessions', token)).toBe(false);
    await db.update('shifting@cap.test', { set: { roles: ['researcher'] } });
    expect(await turnedAway('GET', '/admin/sessions', token)).toBe(true);
  });

  it('/admin/me reports the roles from the account, not from the token', async () => {
    const token = await person('whoami@cap.test', ['author', 'researcher']);
    const me = await (await call('GET', '/admin/me', token)).json() as any;
    expect(me).toEqual({ email: 'whoami@cap.test', roles: ['author', 'researcher'] });
  });
});
