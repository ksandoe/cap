/**
 * testActivity.test.ts — The lifecycle test activity (docs/lifecycle-test-activity.md).
 *
 * Guarantees:
 *   1. It is OFF unless TEST_ACTIVITY=on: the module cannot be launched and the route refuses.
 *   2. Its buttons work only on a session of the test module. A real activity's session gets
 *      a 403 and is left untouched, so a button can never mark real work complete. This holds
 *      even when the token CLAIMS the test module but the stored session is a real one.
 *   3. The test module takes no SAP pool account and has no parameters.
 *   4. Pass / fail post a grade of 1.0 / 0.0 through the real completion path, remove the
 *      session, and write NO research record and issue NO badge.
 *   5. A failed grade post is reported (gradePosted: false), not hidden, and the session still ends.
 *   6. In progress shows as "in_progress" on the landing page; reset removes the session so the
 *      next launch is fresh; reset twice is fine.
 *   7. The action acts on the token's own session. No token is a 401; an unknown action a 400.
 *
 * Runs on an ephemeral port against the JSON-file store. No AWS, no Canvas.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';

const grade = vi.hoisted(() => ({ post: vi.fn(async (_s: any, _score: number) => {}) }));
const badge = vi.hoisted(() => ({ issue: vi.fn(async (_s: any) => {}) }));
vi.mock('../services/grade/gradeService', () => ({ postGradeToCanvas: grade.post }));
vi.mock('../services/badge/badgeService',  () => ({ issueBadge: badge.issue }));

process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';   // suppress app.listen's dev boot
process.env.SESSION_JWT_SECRET = 'test-activity-test-secret';
process.env.CAP_LOCAL_DB_FILE  = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'cap-testactivity-test-')), 'db.json');
process.env.CANVAS_MODE        = 'live';         // so "simulated" is false and the mock is what runs

const TEST_MODULE = 'lifecycle-test';
const REAL_MODULE = 'sim-sales-process';

let server: Server;
let base: string;
let api: {
  createSession: (ctx: any) => Promise<{ sessionToken: string }>;
  issueSessionToken: (p: any) => Promise<string>;
  sessionDb: typeof import('../db/sessionDb')['sessionDb'];
  evalDb: typeof import('../db/evalDb')['evalDb'];
};

beforeAll(async () => {
  const { app }            = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  const { sessionDb }      = await import('../db/sessionDb');
  const { evalDb }         = await import('../db/evalDb');
  const { issueSessionToken } = await import('../services/identity/sessionToken');
  const orchestrator       = await import('../services/orchestrator/orchestratorService');
  seedLocalStore();
  api = { createSession: orchestrator.createSession as any, issueSessionToken, sessionDb, evalDb };
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(() => { server?.close(); });

beforeEach(() => {
  process.env.TEST_ACTIVITY = 'on';
  grade.post.mockReset().mockResolvedValue(undefined);
  badge.issue.mockReset().mockResolvedValue(undefined);
});

const idOf = (token: string): string =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sessionId;

let counter = 0;
const launch = async (moduleId: string, learner = `ta-learner-${++counter}`) => {
  const { sessionToken } = await api.createSession({
    canvasUuid: learner, ltiContextId: 'ctx', ltiResourceLinkId: 'link',
    agsEndpoint: 'https://canvas.example.test/ags', lisResultSourcedId: 'y', ltiSub: 'sub', moduleId,
  });
  return { token: sessionToken, id: idOf(sessionToken), learner };
};

const act = async (action: string, token?: string) => {
  const r = await fetch(`${base}/test-activity/${action}`, {
    method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { status: r.status, body: await r.json().catch(() => null) as any };
};

const landing = async (token: string) =>
  (await (await fetch(`${base}/session/status`, { headers: { Authorization: `Bearer ${token}` } })).json() as any).status;

describe('the switch', () => {
  it('refuses to launch the test module when TEST_ACTIVITY is not "on"', async () => {
    for (const value of [undefined, '', 'off', 'true', '1']) {
      if (value === undefined) delete process.env.TEST_ACTIVITY; else process.env.TEST_ACTIVITY = value;
      await expect(launch(TEST_MODULE), `TEST_ACTIVITY=${value}`).rejects.toThrow(/TEST_ACTIVITY_DISABLED/);
    }
  });

  it('refuses every action when it is off, even with a valid token', async () => {
    const real = await launch(REAL_MODULE);                     // any valid token will do
    delete process.env.TEST_ACTIVITY;
    for (const action of ['pass', 'fail', 'in-progress', 'reset']) {
      const r = await act(action, real.token);
      expect(r.status, action).toBe(403);
      expect(r.body.error.code).toBe('TEST_ACTIVITY_DISABLED');
    }
    expect(grade.post).not.toHaveBeenCalled();
  });

  it('refuses to resume an old test session once it is off', async () => {
    const t = await launch(TEST_MODULE, 'ta-resume');
    delete process.env.TEST_ACTIVITY;
    await expect(launch(TEST_MODULE, 'ta-resume')).rejects.toThrow(/TEST_ACTIVITY_DISABLED/);
    process.env.TEST_ACTIVITY = 'on';
    await act('reset', t.token);
  });

  it('accepts "on" in any letter case', async () => {
    process.env.TEST_ACTIVITY = 'ON';
    const t = await launch(TEST_MODULE);
    expect((await act('reset', t.token)).status).toBe(200);
  });
});

describe('launching the test module', () => {
  it('takes no SAP pool account and has no parameters', async () => {
    const t = await launch(TEST_MODULE);
    const s = await api.sessionDb.getSession(t.id) as any;
    expect(s.moduleId).toBe(TEST_MODULE);
    expect(s.sapUsername).toBeUndefined();
    expect(s.parameters).toEqual({});
    expect(await landing(t.token)).toBe('not_started');
  });

  it('resumes the same session on a second launch by the same learner', async () => {
    const a = await launch(TEST_MODULE, 'ta-same');
    const b = await launch(TEST_MODULE, 'ta-same');
    expect(b.id).toBe(a.id);
  });
});

describe('only the test module', () => {
  it('a real activity\'s session gets 403 and is left untouched, for every action', async () => {
    const real = await launch(REAL_MODULE);
    for (const action of ['pass', 'fail', 'in-progress', 'reset']) {
      const r = await act(action, real.token);
      expect(r.status, action).toBe(403);
      expect(r.body.error.code).toBe('NOT_TEST_ACTIVITY');
    }
    const s = await api.sessionDb.getSession(real.id) as any;
    expect(s, 'the real session still exists').toBeTruthy();
    expect(s.state).not.toBe('COMPLETED');
    expect(grade.post).not.toHaveBeenCalled();
    expect(badge.issue).not.toHaveBeenCalled();
  });

  it('a token that CLAIMS the test module over a real session still cannot touch it', async () => {
    const real = await launch(REAL_MODULE);
    const stored = await api.sessionDb.getSession(real.id) as any;
    const forged = await api.issueSessionToken({
      sessionId: real.id, tempUserId: stored.tempUserId, moduleId: TEST_MODULE,
      currentPhase: 1, canvasUuid: stored.canvasUuid,
    });
    for (const action of ['pass', 'reset']) {
      const r = await act(action, forged);
      expect(r.status, action).toBe(403);
    }
    expect(await api.sessionDb.getSession(real.id), 'the real session still exists').toBeTruthy();
    expect(grade.post).not.toHaveBeenCalled();
  });
});

describe('the four actions', () => {
  it('pass posts 1.0, removes the session, and writes no research record and no badge', async () => {
    const save = vi.spyOn(api.evalDb, 'saveAttempt');
    const t = await launch(TEST_MODULE);
    const r = await act('pass', t.token);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, action: 'pass', score: 1, gradePosted: true, simulated: false });
    expect(grade.post).toHaveBeenCalledTimes(1);
    expect(grade.post.mock.calls[0][1]).toBe(1);
    expect(grade.post.mock.calls[0][0].sessionId).toBe(t.id);
    expect(await api.sessionDb.getSession(t.id)).toBeFalsy();
    expect(await landing(t.token)).toBe('ended');
    expect(save).not.toHaveBeenCalled();
    expect(badge.issue).not.toHaveBeenCalled();
    save.mockRestore();
  });

  it('fail posts 0.0 and removes the session, with no research record and no badge', async () => {
    const save = vi.spyOn(api.evalDb, 'saveAttempt');
    const t = await launch(TEST_MODULE);
    const r = await act('fail', t.token);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, action: 'fail', score: 0, gradePosted: true });
    expect(grade.post.mock.calls[0][1]).toBe(0);
    expect(await api.sessionDb.getSession(t.id)).toBeFalsy();
    expect(save).not.toHaveBeenCalled();
    expect(badge.issue).not.toHaveBeenCalled();
    save.mockRestore();
  });

  it('reports a failed grade post instead of hiding it, and the session still ends', async () => {
    grade.post.mockRejectedValue(new Error('canvas said no'));
    const t = await launch(TEST_MODULE);
    const r = await act('pass', t.token);
    expect(r.status).toBe(200);
    expect(r.body.gradePosted).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain('canvas said no');   // the detail stays in the log
    expect(await api.sessionDb.getSession(t.id)).toBeFalsy();
  });

  it('in-progress makes the landing page say in progress and keeps the session', async () => {
    const t = await launch(TEST_MODULE);
    expect(await landing(t.token)).toBe('not_started');
    expect((await act('in-progress', t.token)).status).toBe(200);
    expect(await landing(t.token)).toBe('in_progress');
    expect(await api.sessionDb.getSession(t.id)).toBeTruthy();
    expect(grade.post).not.toHaveBeenCalled();
  });

  it('reset removes the session, so the next launch is a fresh one', async () => {
    const t = await launch(TEST_MODULE, 'ta-reset');
    await act('in-progress', t.token);
    const r = await act('reset', t.token);
    expect(r.status).toBe(200);
    expect(await api.sessionDb.getSession(t.id)).toBeFalsy();
    expect(await landing(t.token)).toBe('ended');
    const again = await launch(TEST_MODULE, 'ta-reset');
    expect(again.id).not.toBe(t.id);
    expect(await landing(again.token)).toBe('not_started');
    expect(grade.post).not.toHaveBeenCalled();
  });

  it('reset twice is fine; pass or in-progress on an ended session is a clear 409', async () => {
    const t = await launch(TEST_MODULE);
    await act('pass', t.token);
    expect((await act('reset', t.token)).status).toBe(200);
    expect((await act('reset', t.token)).status).toBe(200);
    for (const action of ['pass', 'fail', 'in-progress']) {
      const r = await act(action, t.token);
      expect(r.status, action).toBe(409);
      expect(r.body.error.code).toBe('SESSION_ENDED');
    }
    expect(grade.post).toHaveBeenCalledTimes(1);                       // only the first pass
  });

  it('a saved test session can still be passed', async () => {
    const t = await launch(TEST_MODULE);
    await api.sessionDb.updateSession(t.id, { state: 'SAVED' });
    expect((await act('pass', t.token)).status).toBe(200);
  });
});

describe('the route', () => {
  it('needs a session token', async () => {
    expect((await act('pass')).status).toBe(401);
    expect(grade.post).not.toHaveBeenCalled();
  });

  it('rejects an unknown action', async () => {
    const t = await launch(TEST_MODULE);
    const r = await act('explode', t.token);
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('UNKNOWN_ACTION');
    expect(await api.sessionDb.getSession(t.id)).toBeTruthy();
  });

  it('is hidden from the launchpad module list unless the switch is on', async () => {
    const { listModules } = await import('../db/localStore');
    expect(listModules().map(m => m.moduleId)).toContain(TEST_MODULE);
    delete process.env.TEST_ACTIVITY;
    expect(listModules().map(m => m.moduleId)).not.toContain(TEST_MODULE);
  });
});
