/**
 * testActivity.test.ts — The lifecycle test activity (docs/lifecycle-test-activity.md).
 *
 * Guarantees:
 *   1. It works only in a test course (here: CAP_MODE=test, the server-wide switch; per-course
 *      marks are tested in testMode.test.ts): elsewhere the module cannot be launched and the
 *      route refuses.
 *   2. Its buttons work only on a session of the test module. A real activity's session gets
 *      a 403 and is left untouched, so a button can never mark real work complete. This holds
 *      even when the token CLAIMS the test module but the stored session is a real one.
 *   3. The test module takes no SAP pool account and has no parameters.
 *   4. Pass / fail post a grade of 1.0 / 0.0 through the real completion path, remove the
 *      session, and write NO research record and issue NO badge.
 *   5. A failed grade post is reported with a redacted reason (step, HTTP status, the start of
 *      Canvas's answer: no token, key, e-mail address or address path), the test session is KEPT,
 *      and "repost" posts the same score again, ending the session on success. Real completion
 *      is unchanged: it still deletes the session whatever the grade post does.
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
import { GradeError } from '../services/grade/gradeDiagnostics';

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
  finishSession: typeof import('../services/orchestrator/orchestratorService')['finishSession'];
};

beforeAll(async () => {
  const { app }            = await import('../app');
  const { seedLocalStore } = await import('../db/localStore');
  const { sessionDb }      = await import('../db/sessionDb');
  const { evalDb }         = await import('../db/evalDb');
  const { issueSessionToken } = await import('../services/identity/sessionToken');
  const orchestrator       = await import('../services/orchestrator/orchestratorService');
  seedLocalStore();
  api = {
    createSession: orchestrator.createSession as any, issueSessionToken, sessionDb, evalDb,
    finishSession: orchestrator.finishSession,
  };
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(() => { server?.close(); });

beforeEach(() => {
  process.env.CAP_MODE = 'test';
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
  it('refuses to launch the test module outside a test course', async () => {
    for (const value of [undefined, '', 'production', 'on', 'true', '1']) {
      if (value === undefined) delete process.env.CAP_MODE; else process.env.CAP_MODE = value;
      await expect(launch(TEST_MODULE), `CAP_MODE=${value}`).rejects.toThrow(/TEST_ACTIVITY_DISABLED/);
    }
  });

  it('refuses every action on a token from outside a test course, even a valid one', async () => {
    delete process.env.CAP_MODE;
    const real = await launch(REAL_MODULE);                     // a valid token, issued in production
    for (const action of ['pass', 'fail', 'in-progress', 'reset', 'repost']) {
      const r = await act(action, real.token);
      expect(r.status, action).toBe(403);
      expect(r.body.error.code).toBe('TEST_ACTIVITY_DISABLED');
    }
    expect(grade.post).not.toHaveBeenCalled();
  });

  it('refuses to resume an old test session once it is off', async () => {
    const t = await launch(TEST_MODULE, 'ta-resume');
    delete process.env.CAP_MODE;
    await expect(launch(TEST_MODULE, 'ta-resume')).rejects.toThrow(/TEST_ACTIVITY_DISABLED/);
    process.env.CAP_MODE = 'test';
    await act('reset', t.token);
  });

  it('accepts "test" in any letter case, with spaces around it', async () => {
    process.env.CAP_MODE = ' TEST ';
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
    for (const action of ['pass', 'fail', 'in-progress', 'reset', 'repost']) {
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
    for (const action of ['pass', 'reset', 'repost']) {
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
    // WP7 S1: a finished activity reads as Completed (from the completion record), not "ended".
    expect(await landing(t.token)).toBe('completed');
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

  it('reports a failed grade post instead of hiding it', async () => {
    grade.post.mockRejectedValue(new Error('canvas said no'));
    const t = await launch(TEST_MODULE);
    const r = await act('pass', t.token);
    expect(r.status).toBe(200);
    expect(r.body.gradePosted).toBe(false);
    expect(r.body.gradeError.message).toContain('canvas said no');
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

  it('is hidden from the launchpad module list unless the server is in test mode', async () => {
    const { launchpadModules } = await import('../routes/dev');
    const { recipeDb } = await import('../db/recipeDb');
    const ids = async () => launchpadModules(await recipeDb.listActiveModules()).map(m => m.moduleId);
    expect(await ids()).toContain(TEST_MODULE);
    delete process.env.CAP_MODE;
    expect(await ids()).not.toContain(TEST_MODULE);
    process.env.CAP_MODE = 'test';
  });
});

describe('grade failure diagnostics', () => {
  const canvas401 = () => Object.assign(new Error('Request failed with status code 401'), {
    isAxiosError: true,
    response: { status: 401, data: { errors: [{ message: 'Invalid access token' }] } },
  });

  it('shows the HTTP status and Canvas\'s answer, and keeps the session', async () => {
    grade.post.mockRejectedValue(canvas401());
    const t = await launch(TEST_MODULE);
    const r = await act('pass', t.token);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, action: 'pass', score: 1, gradePosted: false, canPostAgain: true });
    expect(r.body.gradeError).toMatchObject({ step: 'request', status: 401 });
    expect(r.body.gradeError.body).toContain('Invalid access token');
    expect(typeof r.body.durationMs).toBe('number');
    const kept = await api.sessionDb.getSession(t.id) as any;
    expect(kept.state).toBe('COMPLETED');
    expect(kept.testLastScore).toBe(1);
    expect(await landing(t.token)).toBe('completed');
  });

  it('names the step when the grade client throws a GradeError', async () => {
    grade.post.mockRejectedValue(new GradeError('token', { status: 400, body: { error: 'invalid_client' } }));
    const t = await launch(TEST_MODULE);
    const r = await act('pass', t.token);
    expect(r.body.gradeError).toMatchObject({ step: 'token', status: 400 });
    expect(r.body.gradeError.body).toContain('invalid_client');
  });

  it('removes secrets, e-mail addresses and address paths, and cuts long answers', async () => {
    // Built at run time from obvious dummy parts, so no token- or key-shaped text is written in
    // the source (secret scanners flag it, even when it is made up).
    const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
    const jwt = [b64({ alg: 'RS256' }), b64({ sub: 'dummy' }), b64('dummy-signature-not-real')].join('.');
    const keyBody = 'DUMMY-KEY-BODY-NOT-REAL';
    const pem = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + `\n${keyBody}\n` + ['-----END', 'PRIVATE KEY-----'].join(' ');
    const err = Object.assign(
      new Error('Failed for student@example.edu at https://canvas.example.test/api/lti/courses/1234/line_items/99 with Bearer abc123token'), {
        isAxiosError: true,
        response: { status: 403, data:
          `<html>${jwt} ${pem} client_assertion=${jwt} access_token: "tok123" ${'A'.repeat(80)} admin@x.org ${'word '.repeat(400)}</html>` },
      });
    grade.post.mockRejectedValue(err);
    const t = await launch(TEST_MODULE);
    const r = await act('pass', t.token);
    const shown = JSON.stringify(r.body.gradeError);
    expect(jwt.startsWith('eyJ')).toBe(true);                  // the dummy really is token-shaped
    for (const secret of [jwt, keyBody, 'student@example.edu', 'admin@x.org',
                          '/api/lti/courses/1234', 'abc123token', 'tok123', 'A'.repeat(40)])
      expect(shown, secret).not.toContain(secret);
    expect(shown).toContain('canvas.example.test');            // where it went is useful and not secret
    expect(r.body.gradeError.body.length).toBeLessThanOrEqual(601);
    expect(r.body.gradeError.message.length).toBeLessThanOrEqual(241);
  });

  it('post again sends the same score once more, and a success ends the session', async () => {
    const save = vi.spyOn(api.evalDb, 'saveAttempt');
    grade.post.mockRejectedValueOnce(canvas401());
    const t = await launch(TEST_MODULE);
    expect((await act('fail', t.token)).body.gradePosted).toBe(false);
    const r = await act('repost', t.token);                    // the mock now resolves again
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, action: 'repost', score: 0, gradePosted: true });
    expect(r.body.gradeError).toBeUndefined();
    expect(grade.post).toHaveBeenCalledTimes(2);
    expect(grade.post.mock.calls.map(c => c[1])).toEqual([0, 0]);
    expect(grade.post.mock.calls[1][0].sessionId).toBe(t.id);
    expect(await api.sessionDb.getSession(t.id)).toBeFalsy();
    expect(save).not.toHaveBeenCalled();
    expect(badge.issue).not.toHaveBeenCalled();
    save.mockRestore();
  });

  it('post again that fails again keeps the session, and Reset removes it', async () => {
    grade.post.mockRejectedValue(canvas401());
    const t = await launch(TEST_MODULE);
    await act('pass', t.token);
    const r = await act('repost', t.token);
    expect(r.body).toMatchObject({ gradePosted: false, canPostAgain: true, score: 1 });
    expect(await api.sessionDb.getSession(t.id)).toBeTruthy();
    expect((await act('reset', t.token)).status).toBe(200);
    expect(await api.sessionDb.getSession(t.id)).toBeFalsy();
  });

  it('post again is refused when there is no failed post to repeat', async () => {
    const t = await launch(TEST_MODULE);
    for (const step of ['fresh', 'in progress', 'passed']) {
      if (step === 'in progress') await act('in-progress', t.token);
      if (step === 'passed') await act('pass', t.token);          // succeeds, so the session is gone
      const r = await act('repost', t.token);
      expect(r.status, step).toBe(409);
      expect(r.body.error.code).toBe('NOTHING_TO_REPOST');
    }
    expect(grade.post).toHaveBeenCalledTimes(1);                  // only the one pass
  });

  it('a kept session cannot be passed again, and a relaunch starts a fresh one', async () => {
    grade.post.mockRejectedValue(canvas401());
    const t = await launch(TEST_MODULE, 'ta-kept');
    await act('pass', t.token);
    const again = await act('pass', t.token);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('SESSION_ENDED');
    const fresh = await launch(TEST_MODULE, 'ta-kept');
    expect(fresh.id).not.toBe(t.id);
    // The fresh session is live, and the landing page says Completed (WP7 S1) with a button
    // that opens the activity again; only Complete reset makes it "not started".
    expect(await landing(fresh.token)).toBe('completed');
    await act('reset', t.token);
  });

  it('real completion still deletes the session when the grade post fails, and still issues the badge', async () => {
    const real = await launch(REAL_MODULE);
    const stored = await api.sessionDb.getSession(real.id) as any;
    grade.post.mockRejectedValue(canvas401());
    const out = await api.finishSession(stored, true);
    expect(out).toMatchObject({ score: 1, gradePosted: false });
    expect(out.gradeError?.status).toBe(401);
    expect(await api.sessionDb.getSession(real.id)).toBeFalsy();
    expect(badge.issue).toHaveBeenCalledTimes(1);
  });
});
