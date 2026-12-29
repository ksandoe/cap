/**
 * activityBinding.test.ts — A7: each Canvas assignment opens the activity it is mapped to.
 *
 * Covers: an unmapped assignment shows the activity picker (no default); choosing maps it and
 * later launches go straight to the activity; one assignment per activity per course (the picker
 * disables used ones, and the table refuses them even if the page is bypassed); another course
 * may use the same activity; the setup ticket (tampered, expired, reused); staff changes in the
 * admin app move and free the per-course lock; a custom parameter still wins; failures of the
 * binding table; HTML escaping of Canvas titles; and that logs carry a reference, never the
 * Canvas identifiers or titles.
 *
 * Ephemeral port, local JSON store, a fake platform signing real launch tokens. No AWS.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHmac } from 'crypto';
import { SignJWT } from 'jose';
import type { Server } from 'http';
import { TEST_LIFECYCLE_MODULE_ID } from '@cap/shared';
import { setPlatformEnv, startKeyServer, launch as signedLaunch, CLAIM, ROLE, PLATFORM, DEPLOYMENT, type KeyServer } from './helpers/fakePlatform';
import { tokenFromRedirect } from './helpers/launchCode';

const SECRET = 'binding-test-secret';
process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';
process.env.SESSION_JWT_SECRET = SECRET;
process.env.CAP_LOCAL_DB_FILE  = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-binding-test-')), 'db.json');
process.env.FRONTEND_URL       = 'https://app.example.test';
// Set on purpose: it must be ignored now (there is no default activity).
process.env.LTI_DEFAULT_ACTIVITY_ID = 'sim-sales-process';
setPlatformEnv();

let server: Server;
let base = '';
let ks: KeyServer;
let staffToken = '';
let activities: string[] = [];
let bindingDb: typeof import('../db/bindingDb')['bindingDb'];
let mod: typeof import('../services/lti/activityBinding');

beforeAll(async () => {
  ks = await startKeyServer();
  const { app } = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  seedLocalStore();
  ({ bindingDb } = await import('../db/bindingDb'));
  mod = await import('../services/lti/activityBinding');
  const { recipeDb } = await import('../db/recipeDb');
  activities = (await recipeDb.listActiveModules()).map(m => m.moduleId);
  const { adminUserDb } = await import('../db/adminUserDb');
  const { issueAdminToken } = await import('../services/identity/adminToken');
  await adminUserDb.create({ email: 'teacher@cap.local', roles: ['instructor'], active: true, createdAt: new Date().toISOString(), createdBy: 'test' });
  staffToken = await issueAdminToken('teacher@cap.local');
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => { server?.close(); await ks?.close(); });

/** A launch from one Canvas assignment, by an instructor unless `extra` says otherwise. */
const placement = (link: string, ctx = 'course-A', extra: Record<string, unknown> = {}) => signedLaunch(base, ks, {
  [CLAIM.resourceLink]: { id: link, title: `Assignment ${link}` },
  [CLAIM.context]:      { id: ctx, title: `Course ${ctx}` },
  [CLAIM.roles]:        [ROLE.instructor],
  ...extra,
});

const moduleOf = async (r: Response) => {
  expect(r.status).toBe(302);
  const token = await tokenFromRedirect(base, r);
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).moduleId as string;
};

/** Launch an unmapped assignment; return the picker page and the ticket it carries. */
async function picker(link: string, ctx = 'course-A', extra: Record<string, unknown> = {}) {
  const r = await placement(link, ctx, extra);
  expect(r.status).toBe(200);
  const html = await r.text();
  const ticket = /name="ticket" value="([^"]+)"/.exec(html)?.[1] ?? '';
  expect(ticket).not.toBe('');
  return { html, ticket };
}

const setup = (fields: Record<string, string>) => fetch(`${base}/lti/setup`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
});

/** Is this activity offered (enabled) on the picker page? */
const offered  = (html: string, id: string) => new RegExp(`value="${id}" required`).test(html);
const disabled = (html: string, id: string) => new RegExp(`value="${id}" disabled`).test(html);

const staff = (p: string, method = 'GET', body?: unknown) => fetch(base + p, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const keysFor = (link: string, ctx = 'course-A') => mod.bindingKeys({
  iss: PLATFORM, [CLAIM.deployment]: DEPLOYMENT,
  [CLAIM.resourceLink]: { id: link }, [CLAIM.context]: { id: ctx },
});

async function captureLogs(body: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const spies = (['log', 'warn', 'error', 'info'] as const).map(m =>
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); }));
  try { await body(); } finally { spies.forEach(s => s.mockRestore()); }
  return lines.join('\n');
}

describe('the seeded activities', () => {
  it('include at least two to choose from', () => {
    expect(activities.length).toBeGreaterThanOrEqual(2);
  });
});

describe('an unmapped assignment', () => {
  it('shows the activity picker, not a default activity', async () => {
    const logs = await captureLogs(async () => {
      const { html } = await picker('unmapped-1');
      expect(html).toMatch(/Set up this assignment/);
      expect(html).toMatch(/Assignment unmapped-1/);
      // Outside a test course the lifecycle test activity is not offered (2026-12-test-mode).
      for (const a of activities) expect(offered(html, a), a).toBe(a !== TEST_LIFECYCLE_MODULE_ID);
      expect(html).toMatch(/<form method="post" action="setup">/);
    });
    expect(logs).toMatch(/LTI_LINK_SETUP_SHOWN/);
  });

  it('is recorded once with its course and assignment titles, and no activity', async () => {
    await placement('unmapped-2');
    await placement('unmapped-2');
    const { platformKey, linkKey } = keysFor('unmapped-2');
    const row = await bindingDb.get(platformKey, linkKey);
    expect(row).toMatchObject({ contextTitle: 'Course course-A', resourceLinkTitle: 'Assignment unmapped-2' });
    expect(row?.activityId).toBeUndefined();
    expect((await bindingDb.list()).filter(r => r.linkKey === linkKey)).toHaveLength(1);
  });

  it('escapes Canvas titles on the picker page', async () => {
    const r = await signedLaunch(base, ks, {
      [CLAIM.resourceLink]: { id: 'xss-link', title: '<script>alert(1)</script>' },
      [CLAIM.context]:      { id: 'course-X', title: 'A "quoted" & <b>bold</b> course' },
      [CLAIM.roles]:        [ROLE.instructor],
    });
    const html = await r.text();
    expect(html).not.toMatch(/<script>alert/);
    expect(html).not.toMatch(/<b>bold/);
    expect(html).toMatch(/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    expect(html).toMatch(/A &quot;quoted&quot; &amp; &lt;b&gt;bold/);
  });
});

describe('choosing an activity on the picker', () => {
  it('maps the assignment, and later launches go straight to the activity', async () => {
    const { ticket } = await picker('sales');
    const logs = await captureLogs(async () => {
      const r = await setup({ ticket, activityId: activities[0] });
      expect(r.status).toBe(200);
      expect(await r.text()).toMatch(/Open the assignment from Canvas again/);
    });
    expect(logs).toMatch(/ACTIVITY_BINDING_CHANGED/);
    expect(logs).toMatch(/canvas-setup/);
    expect(await moduleOf(await placement('sales'))).toBe(activities[0]);
    expect(await moduleOf(await placement('sales'))).toBe(activities[0]);
  });

  it('makes two assignments in one course open two different activities', async () => {
    const { html, ticket } = await picker('lifecycle');
    expect(disabled(html, activities[0])).toBe(true);
    expect(html).toMatch(/already used by “Assignment sales” in this course/);
    expect((await setup({ ticket, activityId: activities[1] })).status).toBe(200);
    expect(await moduleOf(await placement('sales'))).toBe(activities[0]);
    expect(await moduleOf(await placement('lifecycle'))).toBe(activities[1]);
  });

  it('refuses an activity another assignment in the course already uses, even if the page is bypassed', async () => {
    const { ticket } = await picker('third');
    const r = await setup({ ticket, activityId: activities[0] });
    expect(r.status).toBe(409);
    expect(await r.text()).toMatch(/already used by another assignment in this course/);
    const { platformKey, linkKey } = keysFor('third');
    expect((await bindingDb.get(platformKey, linkKey))?.activityId).toBeUndefined();
  });

  it('lets another course use the same activity', async () => {
    const { html, ticket } = await picker('sales', 'course-B');
    expect(offered(html, activities[0])).toBe(true);
    expect((await setup({ ticket, activityId: activities[0] })).status).toBe(200);
    expect(await moduleOf(await placement('sales', 'course-B'))).toBe(activities[0]);
  });

  it('refuses a choice that is not a published activity, and shows the picker again', async () => {
    const { ticket } = await picker('fourth');
    const r = await setup({ ticket, activityId: 'no-such-activity' });
    expect(r.status).toBe(400);
    expect(await r.text()).toMatch(/Choose one of the activities listed/);
    expect((await setup({ ticket })).status).toBe(400);
  });

  it('will not change an assignment that is already mapped', async () => {
    const { ticket } = await picker('fifth', 'course-C');
    expect((await setup({ ticket, activityId: activities[0] })).status).toBe(200);
    const again = await setup({ ticket, activityId: activities[1] });
    expect(again.status).toBe(409);
    expect(await again.text()).toMatch(/already set up/);
    expect(await moduleOf(await placement('fifth', 'course-C'))).toBe(activities[0]);
  });

  it('lets a custom parameter win over the mapping', async () => {
    // A module that is ready (has check-in questions) and is not the mapped one.
    const named = activities[0] === 'demo-sales-process' ? 'sim-sales-process' : 'demo-sales-process';
    const r = await placement('sales', 'course-A', { [CLAIM.custom]: { activity_id: named } });
    expect(await moduleOf(r)).toBe(named);
  });
});

describe('the setup ticket', () => {
  const setupKey = () => createHmac('sha256', SECRET).update('cap-lti-setup-v1').digest();
  const forge = (key: Uint8Array, exp: number | string, aud = 'cap-lti-setup') => {
    const { platformKey, linkKey } = keysFor('forged', 'course-F');
    return new SignJWT({ pk: platformKey, lk: linkKey })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('cap').setAudience(aud)
      .setIssuedAt().setExpirationTime(exp).sign(key);
  };

  it('is required and must not be altered', async () => {
    expect((await setup({ activityId: activities[0] })).status).toBe(400);
    const { ticket } = await picker('tamper');
    const [h, p, s] = ticket.split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    const other = Buffer.from(JSON.stringify({ ...claims, lk: keysFor('sales').linkKey })).toString('base64url');
    expect((await setup({ ticket: `${h}.${other}.${s}`, activityId: activities[1] })).status).toBe(400);
  });

  it('is refused once expired, or signed with another key or for another purpose', async () => {
    const expired = await forge(setupKey(), Math.floor(Date.now() / 1000) - 10);
    const r = await setup({ ticket: expired, activityId: activities[0] });
    expect(r.status).toBe(400);
    expect(await r.text()).toMatch(/expired/);
    expect((await setup({ ticket: await forge(new TextEncoder().encode('x'.repeat(32)), '10m'), activityId: activities[0] })).status).toBe(400);
    expect((await setup({ ticket: await forge(setupKey(), '10m', 'cap-session'), activityId: activities[0] })).status).toBe(400);
    // a valid ticket for the same placement works (so the checks above are what refused)
    expect((await setup({ ticket: await forge(setupKey(), '10m'), activityId: activities[1] })).status).toBe(200);
  });
});

describe('staff changes in the admin app', () => {
  it('lists assignments with titles and the mapped activity, without lock rows', async () => {
    const r = await staff('/admin/bindings');
    expect(r.status).toBe(200);
    const body = await r.json() as any;
    const row = body.bindings.find((b: any) => b.linkKey === keysFor('sales').linkKey && b.platformKey === keysFor('sales').platformKey);
    expect(row).toMatchObject({ resourceLinkTitle: 'Assignment sales', contextTitle: 'Course course-A', activityId: activities[0] });
    expect(row.activityTitle).toBeTruthy();
    expect(body.bindings.some((b: any) => b.linkKey.startsWith('#'))).toBe(false);
    expect(body.activities.map((a: any) => a.moduleId)).toEqual(expect.arrayContaining(activities));
  });

  it('refuses an activity another assignment in the course uses', async () => {
    const r = await staff('/admin/bindings', 'POST', { ...keysFor('third'), activityId: activities[0] });
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).error.code).toBe('ACTIVITY_IN_USE');
  });

  it('asks for confirmation before moving an assignment, and moving frees the old activity', async () => {
    // free activities[1] in course-A first: "lifecycle" holds it
    expect((await staff('/admin/bindings/unbind', 'POST', keysFor('lifecycle'))).status).toBe(200);
    const move = { ...keysFor('sales'), activityId: activities[1] };
    const r = await staff('/admin/bindings', 'POST', move);
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).error.code).toBe('CONFIRM_REBIND');
    expect(await moduleOf(await placement('sales'))).toBe(activities[0]);
    expect((await staff('/admin/bindings', 'POST', { ...move, confirm: true })).status).toBe(200);
    expect(await moduleOf(await placement('sales'))).toBe(activities[1]);
    // mapping to the activity it already has needs no confirmation
    expect((await staff('/admin/bindings', 'POST', move)).status).toBe(200);
    // the activity "sales" left is free for another assignment in the course
    const { html, ticket } = await picker('third');
    expect(offered(html, activities[0])).toBe(true);
    expect(disabled(html, activities[1])).toBe(true);
    expect((await setup({ ticket, activityId: activities[0] })).status).toBe(200);
  });

  it('unsetting returns the assignment to the picker and frees its activity', async () => {
    expect((await staff('/admin/bindings/unbind', 'POST', keysFor('third'))).status).toBe(200);
    const { html } = await picker('third');
    expect(offered(html, activities[0])).toBe(true);
    expect((await staff('/admin/bindings', 'POST', { ...keysFor('unmapped-2'), activityId: activities[0] })).status).toBe(200);
    expect((await staff('/admin/bindings/unbind', 'POST', keysFor('never-launched'))).status).toBe(404);
  });

  it('refuses an unknown activity and an assignment never launched', async () => {
    expect((await staff('/admin/bindings', 'POST', { ...keysFor('sales'), activityId: 'no-such-activity' })).status).toBe(400);
    expect((await staff('/admin/bindings', 'POST', { ...keysFor('never-launched'), activityId: activities[0] })).status).toBe(404);
    expect((await staff('/admin/bindings', 'POST', { platformKey: 'x', linkKey: 'y', activityId: activities[0] })).status).toBe(400);
  });

  it('is refused without an admin sign-in', async () => {
    expect((await fetch(base + '/admin/bindings')).status).toBe(401);
  });
});

describe('failures of the binding table', () => {
  it('a failed read refuses the launch instead of offering setup', async () => {
    const spy = vi.spyOn(bindingDb, 'get').mockRejectedValueOnce(Object.assign(new Error('boom'), { name: 'ProvisionedThroughputExceededException' }));
    try {
      const r = await placement('sales');
      expect(r.status).toBe(500);
      expect(await r.text()).not.toMatch(/Set up this assignment/);
    } finally { spy.mockRestore(); }
  });

  it('a failed "seen" record still shows the picker, and choosing still works', async () => {
    const spy = vi.spyOn(bindingDb, 'noteSeen').mockRejectedValueOnce(new Error('boom'));
    try {
      let ticket = '';
      const logs = await captureLogs(async () => { ({ ticket } = await picker('unseen', 'course-U')); });
      expect(logs).toMatch(/LTI_LINK_NOT_RECORDED/);
      expect((await setup({ ticket, activityId: activities[0] })).status).toBe(200);
      expect(await moduleOf(await placement('unseen', 'course-U'))).toBe(activities[0]);
    } finally { spy.mockRestore(); }
  });
});

describe('what reaches the logs', () => {
  it('a reference to the assignment, never its ids or titles', async () => {
    const logs = await captureLogs(async () => {
      const { ticket } = await picker('secret-link-id', 'secret-course-id');
      await setup({ ticket, activityId: activities[0] });
      await placement('secret-link-id', 'secret-course-id');
    });
    expect(logs).toMatch(/linkRef/);
    expect(logs).not.toMatch(/secret-link-id|secret-course-id|Assignment secret|Course secret/);
  });
});

describe('the binding table itself', () => {
  const now = () => new Date().toISOString();

  it('will not bind or unbind a placement it must already know, and creates no row trying', async () => {
    const before = (await bindingDb.list()).length;
    expect(await bindingDb.bind('p|x', 'c|never', activities[0], 'teacher@cap.local', now(), { mustExist: true, onlyIfUnbound: false })).toBe('not_found');
    expect(await bindingDb.unbind('p|x', 'c|never', 'teacher@cap.local', now())).toBe(false);
    expect(await bindingDb.get('p|x', 'c|never')).toBeNull();
    expect((await bindingDb.list()).length).toBe(before);
  });

  it('lets only one of two simultaneous choices of one activity in a course through', async () => {
    const opts = { mustExist: false, onlyIfUnbound: true };
    const results = await Promise.all([
      bindingDb.bind('p|race', 'c|one', 'act-race', 'a', now(), opts),
      bindingDb.bind('p|race', 'c|two', 'act-race', 'b', now(), opts),
    ]);
    expect(results.sort()).toEqual(['ok', 'taken']);
    const rows = await bindingDb.listForContext('p|race', 'c');
    expect(rows.filter(r => r.activityId === 'act-race')).toHaveLength(1);
  });

  it('keys on deployment and course: the same link id elsewhere is a different assignment', () => {
    const other = mod.bindingKeys({ iss: PLATFORM, [CLAIM.deployment]: 'other-deployment',
      [CLAIM.resourceLink]: { id: 'sales' }, [CLAIM.context]: { id: 'course-A' } });
    expect(other.linkKey).toBe(keysFor('sales').linkKey);
    expect(other.platformKey).not.toBe(keysFor('sales').platformKey);
    expect(keysFor('sales', 'course-B').linkKey).not.toBe(keysFor('sales').linkKey);
  });
});

describe('bindingKeys and cleanTitle', () => {
  it('cannot be made to collide with a "|" inside an identifier', () => {
    const a = mod.bindingKeys({ iss: 'i', [CLAIM.deployment]: 'd', [CLAIM.context]: { id: 'a|b' }, [CLAIM.resourceLink]: { id: 'c' } });
    const b = mod.bindingKeys({ iss: 'i', [CLAIM.deployment]: 'd', [CLAIM.context]: { id: 'a' },   [CLAIM.resourceLink]: { id: 'b|c' } });
    expect(a.linkKey).not.toBe(b.linkKey);
  });

  it('a course id cannot be made to look like a lock row', () => {
    const k = mod.bindingKeys({ iss: 'i', [CLAIM.deployment]: 'd', [CLAIM.context]: { id: '#activity' }, [CLAIM.resourceLink]: { id: 'x' } });
    expect(k.linkKey.startsWith('#')).toBe(false);
  });

  it('strips control characters and bounds the length of titles', () => {
    expect(mod.cleanTitle('Week 1\nsurvey\u0007')).toBe('Week 1 survey');
    expect(mod.cleanTitle('x'.repeat(500))).toHaveLength(200);
    expect(mod.cleanTitle(42)).toBeUndefined();
    expect(mod.cleanTitle('   ')).toBeUndefined();
  });
});
