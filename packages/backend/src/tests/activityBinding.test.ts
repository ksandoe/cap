/**
 * activityBinding.test.ts — A7: a verified launch opens the activity its Canvas placement is bound to.
 *
 * Covers: unbound placements are recorded (with titles) and refused or sent to the transitional
 * default; staff bind them in the admin app; two placements open two different activities; a
 * custom parameter still wins; re-binding needs confirmation; unbinding; failures of the binding
 * table; and that logs carry a reference, never the Canvas identifiers or titles.
 *
 * Ephemeral port, local JSON store, a fake platform signing real launch tokens. No AWS.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';
import { setPlatformEnv, startKeyServer, launch as signedLaunch, CLAIM, PLATFORM, DEPLOYMENT, type KeyServer } from './helpers/fakePlatform';

process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';
process.env.SESSION_JWT_SECRET = 'binding-test-secret';
process.env.CAP_LOCAL_DB_FILE  = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-binding-test-')), 'db.json');
process.env.FRONTEND_URL       = 'https://app.example.test';
delete process.env.LTI_DEFAULT_ACTIVITY_ID;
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

/** A launch from one Canvas placement. */
const placement = (link: string, ctx = 'course-A', extra: Record<string, unknown> = {}) => signedLaunch(base, ks, {
  [CLAIM.resourceLink]: { id: link, title: `Assignment ${link}` },
  [CLAIM.context]:      { id: ctx, title: `Course ${ctx}` },
  ...extra,
});

const moduleOf = (r: Response) => {
  const token = new URL(r.headers.get('location') ?? '').searchParams.get('token') ?? '';
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).moduleId as string;
};

const staff = (p: string, method = 'GET', body?: unknown) => fetch(base + p, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const keysFor = (link: string, ctx = 'course-A') => mod.bindingKeys({
  iss: PLATFORM, [CLAIM.deployment]: DEPLOYMENT,
  [CLAIM.resourceLink]: { id: link }, [CLAIM.context]: { id: ctx },
});

async function withDefault(value: string | undefined, body: () => Promise<void>) {
  const saved = process.env.LTI_DEFAULT_ACTIVITY_ID;
  if (value === undefined) delete process.env.LTI_DEFAULT_ACTIVITY_ID; else process.env.LTI_DEFAULT_ACTIVITY_ID = value;
  try { await body(); } finally {
    if (saved === undefined) delete process.env.LTI_DEFAULT_ACTIVITY_ID; else process.env.LTI_DEFAULT_ACTIVITY_ID = saved;
  }
}

async function captureLogs(body: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const spies = (['log', 'warn', 'error', 'info'] as const).map(m =>
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); }));
  try { await body(); } finally { spies.forEach(s => s.mockRestore()); }
  return lines.join('\n');
}

describe('the seeded activities', () => {
  it('include at least two to bind to', () => {
    expect(activities.length).toBeGreaterThanOrEqual(2);
  });
});

describe('an unbound placement', () => {
  it('is refused with a "not set up" page and a reference when there is no default', async () => {
    const logs = await captureLogs(async () => {
      const r = await placement('unbound-1');
      expect(r.status).toBe(409);
      const text = await r.text();
      expect(text).toMatch(/not connected to an activity yet/);
      expect(text).toMatch(/reference: [0-9A-F]{8}/);
    });
    expect(logs).toMatch(/UNBOUND_LINK/);
  });

  it('is recorded once with its course and assignment titles, and no activity', async () => {
    await placement('unbound-2');
    await placement('unbound-2');
    const { platformKey, linkKey } = keysFor('unbound-2');
    const row = await bindingDb.get(platformKey, linkKey);
    expect(row).toMatchObject({ contextTitle: 'Course course-A', resourceLinkTitle: 'Assignment unbound-2' });
    expect(row?.activityId).toBeUndefined();
    expect((await bindingDb.list()).filter(r => r.linkKey === linkKey)).toHaveLength(1);
  });

  it('opens the transitional default when one is set, and is still recorded', async () => {
    await withDefault(activities[0], async () => {
      const r = await placement('unbound-3');
      expect(r.status).toBe(302);
      expect(moduleOf(r)).toBe(activities[0]);
    });
    const { platformKey, linkKey } = keysFor('unbound-3');
    expect(await bindingDb.get(platformKey, linkKey)).not.toBeNull();
  });
});

describe('binding placements in the admin app', () => {
  it('makes two placements in one course open two different activities', async () => {
    await placement('link-sim');
    await placement('link-test');
    for (const [link, activityId] of [['link-sim', activities[0]], ['link-test', activities[1]]]) {
      const r = await staff('/admin/bindings', 'POST', { ...keysFor(link), activityId });
      expect(r.status).toBe(200);
    }
    await withDefault(undefined, async () => {
      expect(moduleOf(await placement('link-sim'))).toBe(activities[0]);
      expect(moduleOf(await placement('link-test'))).toBe(activities[1]);
    });
  });

  it('binding wins over the default', async () => {
    await withDefault(activities[0], async () => {
      expect(moduleOf(await placement('link-test'))).toBe(activities[1]);
    });
  });

  it('keys on deployment and course too: the same link id elsewhere is not bound', async () => {
    await withDefault(undefined, async () => {
      expect((await placement('link-sim', 'course-B')).status).toBe(409);
    });
    // (A launch from another deployment is refused by verification before any lookup, so the
    // deployment part of the key is checked directly.)
    const other = mod.bindingKeys({ iss: PLATFORM, [CLAIM.deployment]: 'other-deployment',
      [CLAIM.resourceLink]: { id: 'link-sim' }, [CLAIM.context]: { id: 'course-A' } });
    expect(other.linkKey).toBe(keysFor('link-sim').linkKey);
    expect(other.platformKey).not.toBe(keysFor('link-sim').platformKey);
  });

  it('lets a custom parameter win over the binding', async () => {
    const r = await placement('link-sim', 'course-A', { [CLAIM.custom]: { activity_id: 'named-in-launch' } });
    expect(moduleOf(r)).toBe('named-in-launch');
  });

  it('lists placements with titles and the bound activity', async () => {
    const r = await staff('/admin/bindings');
    expect(r.status).toBe(200);
    const body = await r.json() as any;
    const row = body.bindings.find((b: any) => b.linkKey === keysFor('link-sim').linkKey);
    expect(row).toMatchObject({ resourceLinkTitle: 'Assignment link-sim', contextTitle: 'Course course-A', activityId: activities[0] });
    expect(row.activityTitle).toBeTruthy();
    expect(body.activities.map((a: any) => a.moduleId)).toEqual(expect.arrayContaining(activities));
  });

  it('refuses an unknown activity and a placement never seen', async () => {
    expect((await staff('/admin/bindings', 'POST', { ...keysFor('link-sim'), activityId: 'no-such-activity' })).status).toBe(400);
    expect((await staff('/admin/bindings', 'POST', { ...keysFor('never-launched'), activityId: activities[0] })).status).toBe(404);
    expect((await staff('/admin/bindings', 'POST', { platformKey: 'x', linkKey: 'y', activityId: activities[0] })).status).toBe(400);
  });

  it('asks for confirmation before moving a placement to another activity', async () => {
    const move = { ...keysFor('link-sim'), activityId: activities[1] };
    const r = await staff('/admin/bindings', 'POST', move);
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).error.code).toBe('CONFIRM_REBIND');
    expect(moduleOf(await placement('link-sim'))).toBe(activities[0]);
    expect((await staff('/admin/bindings', 'POST', { ...move, confirm: true })).status).toBe(200);
    expect(moduleOf(await placement('link-sim'))).toBe(activities[1]);
    // binding to the activity it already has needs no confirmation
    expect((await staff('/admin/bindings', 'POST', move)).status).toBe(200);
  });

  it('unbinding returns the placement to unbound', async () => {
    expect((await staff('/admin/bindings/unbind', 'POST', keysFor('link-sim'))).status).toBe(200);
    await withDefault(undefined, async () => {
      expect((await placement('link-sim')).status).toBe(409);
    });
    expect((await staff('/admin/bindings/unbind', 'POST', keysFor('never-launched'))).status).toBe(404);
  });

  it('is refused without an admin sign-in', async () => {
    const r = await fetch(base + '/admin/bindings');
    expect(r.status).toBe(401);
  });
});

describe('failures of the binding table', () => {
  it('a failed read refuses the launch instead of falling back to the default', async () => {
    const spy = vi.spyOn(bindingDb, 'get').mockRejectedValueOnce(Object.assign(new Error('boom'), { name: 'ProvisionedThroughputExceededException' }));
    try {
      await withDefault(activities[0], async () => {
        const r = await placement('link-test');
        expect(r.status).toBe(500);
      });
    } finally { spy.mockRestore(); }
  });

  it('a failed "seen" record does not break the launch', async () => {
    const spy = vi.spyOn(bindingDb, 'noteSeen').mockRejectedValueOnce(new Error('boom'));
    try {
      await withDefault(activities[0], async () => {
        const logs = await captureLogs(async () => {
          expect((await placement('unbound-4')).status).toBe(302);
        });
        expect(logs).toMatch(/LTI_LINK_NOT_RECORDED/);
      });
    } finally { spy.mockRestore(); }
  });
});

describe('what reaches the logs', () => {
  it('a reference to the placement, never its ids or titles', async () => {
    const logs = await captureLogs(async () => {
      await placement('secret-link-id', 'secret-course-id');
      await withDefault(activities[0], async () => { await placement('secret-link-id', 'secret-course-id'); });
    });
    expect(logs).toMatch(/linkRef/);
    expect(logs).not.toMatch(/secret-link-id|secret-course-id|Assignment secret|Course secret/);
  });
});

describe('the binding table itself', () => {
  it('will not bind or unbind a placement it has never seen, and creates no row trying', async () => {
    const before = (await bindingDb.list()).length;
    expect(await bindingDb.bind('p|x', 'c|never', activities[0], 'teacher@cap.local', new Date().toISOString())).toBe(false);
    expect(await bindingDb.unbind('p|x', 'c|never', 'teacher@cap.local', new Date().toISOString())).toBe(false);
    expect(await bindingDb.get('p|x', 'c|never')).toBeNull();
    expect((await bindingDb.list()).length).toBe(before);
  });
});

describe('bindingKeys and cleanTitle', () => {
  it('cannot be made to collide with a "|" inside an identifier', () => {
    const a = mod.bindingKeys({ iss: 'i', [CLAIM.deployment]: 'd', [CLAIM.context]: { id: 'a|b' }, [CLAIM.resourceLink]: { id: 'c' } });
    const b = mod.bindingKeys({ iss: 'i', [CLAIM.deployment]: 'd', [CLAIM.context]: { id: 'a' },   [CLAIM.resourceLink]: { id: 'b|c' } });
    expect(a.linkKey).not.toBe(b.linkKey);
  });

  it('strips control characters and bounds the length of titles', () => {
    expect(mod.cleanTitle('Week 1\nsurvey\u0007')).toBe('Week 1 survey');
    expect(mod.cleanTitle('x'.repeat(500))).toHaveLength(200);
    expect(mod.cleanTitle(42)).toBeUndefined();
    expect(mod.cleanTitle('   ')).toBeUndefined();
  });
});
