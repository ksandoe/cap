/**
 * lti.test.ts — LTI login initiation (GET and POST).
 *
 * The LTI standard lets a platform start login with either method, and Canvas is
 * reported to send a POST. Guarantees:
 *   1. GET and POST /lti/oidc/login both redirect to the platform's authorization
 *      endpoint with the same parameters.
 *   2. A request without login_hint, or with a repeated login_hint, is rejected.
 *   3. A server with no LTI settings says so, instead of "Invalid URL".
 *   4. The log line records which parameters arrived, never their values.
 *
 * Runs on an ephemeral port against the JSON-file store — no AWS, no Canvas.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';

process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';   // suppress app.listen's dev boot
process.env.SESSION_JWT_SECRET = 'lti-test-secret';
process.env.CAP_LOCAL_DB_FILE  = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'cap-lti-test-')), 'db.json');

const AUTH_URL = 'https://platform.example.test/api/lti/authorize_redirect';
const CLIENT   = 'test-client-id';
const REDIRECT = 'https://tool.example.test/lti/launch';
const HINT     = 'canvas-user-hint-12345';

let server: Server;
let base: string;

beforeAll(async () => {
  process.env.LTI_OIDC_AUTH_URL = AUTH_URL;
  process.env.LTI_CLIENT_ID     = CLIENT;
  process.env.LTI_REDIRECT_URI  = REDIRECT;
  process.env.LTI_PLATFORM_URL  = 'https://canvas.example.test';
  const { app } = await import('../app');
  // The launch tests below need the simulator module to exist in the store.
  const { seedLocalStore, localModuleConfigDb } = await import('../db/localStore');
  const { PILOT_ASSIGNMENT } = await import('@cap/sim-engine');
  seedLocalStore();
  await localModuleConfigDb.saveConfig({
    moduleId: 'sim-sales-process', overallMin: 60, dimensionFloor: 40,
    activityKind: 'sim', simAssignmentId: PILOT_ASSIGNMENT.id,
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(() => { server?.close(); });

const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();

/** Expect a redirect to the authorization endpoint and return its parameters. */
function authParams(r: Response): URLSearchParams {
  expect(r.status).toBe(302);
  const location = r.headers.get('location') ?? '';
  expect(location.startsWith(AUTH_URL + '?')).toBe(true);
  return new URL(location).searchParams;
}

describe('POST and GET /lti/oidc/login', () => {
  const fields = { iss: 'https://canvas.example.test', login_hint: HINT, lti_message_hint: 'msg-hint-1' };

  it('redirects a GET to the authorization endpoint', async () => {
    const r = await fetch(`${base}/lti/oidc/login?${form(fields)}`, { redirect: 'manual' });
    const p = authParams(r);
    expect(p.get('login_hint')).toBe(HINT);
    expect(p.get('lti_message_hint')).toBe('msg-hint-1');
    expect(p.get('client_id')).toBe(CLIENT);
    expect(p.get('redirect_uri')).toBe(REDIRECT);
    expect(p.get('response_type')).toBe('id_token');
    expect(p.get('response_mode')).toBe('form_post');
    expect(p.get('scope')).toBe('openid');
    expect(p.get('prompt')).toBe('none');
    expect(p.get('state')).toBeTruthy();
    expect(p.get('nonce')).toBeTruthy();
  });

  it('redirects a form POST the same way', async () => {
    const r = await fetch(`${base}/lti/oidc/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form(fields),
      redirect: 'manual',
    });
    const p = authParams(r);
    expect(p.get('login_hint')).toBe(HINT);
    expect(p.get('lti_message_hint')).toBe('msg-hint-1');
    expect(p.get('client_id')).toBe(CLIENT);
    expect(p.get('redirect_uri')).toBe(REDIRECT);
  });

  it('leaves out lti_message_hint when the platform sent none', async () => {
    const r = await fetch(`${base}/lti/oidc/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form({ iss: fields.iss, login_hint: HINT }),
      redirect: 'manual',
    });
    expect(authParams(r).has('lti_message_hint')).toBe(false);
  });

  it('rejects a request without login_hint', async () => {
    const r = await fetch(`${base}/lti/oidc/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form({ iss: fields.iss }),
      redirect: 'manual',
    });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error.code).toBe('LTI_BAD_LOGIN_REQUEST');
  });

  it('rejects a repeated login_hint instead of guessing', async () => {
    const r = await fetch(`${base}/lti/oidc/login?login_hint=a&login_hint=b`, { redirect: 'manual' });
    expect(r.status).toBe(400);
  });
});

describe('server without LTI settings', () => {
  it('says LTI is not configured', async () => {
    const saved = process.env.LTI_OIDC_AUTH_URL;
    delete process.env.LTI_OIDC_AUTH_URL;
    try {
      const r = await fetch(`${base}/lti/oidc/login?login_hint=${HINT}`, { redirect: 'manual' });
      expect(r.status).toBe(500);
      expect(((await r.json()) as any).error.code).toBe('LTI_NOT_CONFIGURED');
    } finally {
      process.env.LTI_OIDC_AUTH_URL = saved;
    }
  });
});

describe('logging', () => {
  it('records which parameters arrived, never their values', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await fetch(`${base}/lti/oidc/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form({ iss: 'https://canvas.example.test', login_hint: HINT, lti_message_hint: 'secret-msg-hint' }),
        redirect: 'manual',
      });
      const printed = JSON.stringify(spy.mock.calls);
      expect(printed).toContain('LTI_LAUNCH_RECEIVED');
      expect(printed).toContain('login_hint');          // the name is logged
      expect(printed).not.toContain(HINT);              // the value is not
      expect(printed).not.toContain('secret-msg-hint');
    } finally {
      spy.mockRestore();
    }
  });
});

// ── Which activity a launch opens ─────────────────────────────────────────────
// The launch token is not yet signature-checked (a known TODO), so these tests
// hand the server an unsigned token. They cover only the choice of activity.
const CUSTOM_CLAIM = 'https://purl.imsglobal.org/spec/lti/claim/custom';

const fakeIdToken = (custom?: Record<string, unknown>, extra?: Record<string, unknown>) => {
  const claims = {
    iss: 'https://canvas.example.test',
    sub: 'student-sub-1',
    'https://purl.imsglobal.org/spec/lti/claim/context': { id: 'ctx-1' },
    'https://purl.imsglobal.org/spec/lti/claim/resource_link': { id: 'link-1' },
    ...(custom ? { [CUSTOM_CLAIM]: custom } : {}),
    ...(extra ?? {}),
  };
  return ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
};

const launch = (custom?: Record<string, unknown>, extra?: Record<string, unknown>) => fetch(`${base}/lti/launch`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: form({ id_token: fakeIdToken(custom, extra), state: 'x' }),
  redirect: 'manual',
});

/** The payload of the one LTI_LAUNCH_CLAIMS log line a launch writes. */
function claimsLogPayload(spy: ReturnType<typeof vi.spyOn>): any {
  const call = spy.mock.calls.find(c => String(c[0]).includes('LTI_LAUNCH_CLAIMS'));
  expect(call, 'expected an LTI_LAUNCH_CLAIMS log line').toBeTruthy();
  return call![1];
}

/** Run `body` with LTI_DEFAULT_ACTIVITY_ID set (or removed), then restore it. */
async function withDefaultActivity(value: string | undefined, body: () => Promise<void>) {
  const saved = process.env.LTI_DEFAULT_ACTIVITY_ID;
  if (value === undefined) delete process.env.LTI_DEFAULT_ACTIVITY_ID;
  else process.env.LTI_DEFAULT_ACTIVITY_ID = value;
  try { await body(); }
  finally {
    if (saved === undefined) delete process.env.LTI_DEFAULT_ACTIVITY_ID;
    else process.env.LTI_DEFAULT_ACTIVITY_ID = saved;
  }
}

describe('resolveActivityId', () => {
  it('prefers the launch parameter over the server default', async () => {
    const { resolveActivityId } = await import('../services/lti/ltiService');
    await withDefaultActivity('default-activity', async () => {
      expect(resolveActivityId({ activity_id: 'from-launch' })).toBe('from-launch');
      expect(resolveActivityId({ module_id: 'legacy-name' })).toBe('legacy-name');
    });
  });

  it('falls back to the server default, and to nothing when neither is set', async () => {
    const { resolveActivityId } = await import('../services/lti/ltiService');
    await withDefaultActivity('default-activity', async () => {
      expect(resolveActivityId({})).toBe('default-activity');
      expect(resolveActivityId({ activity_id: '   ' })).toBe('default-activity');
    });
    await withDefaultActivity(undefined, async () => {
      expect(resolveActivityId({})).toBeUndefined();
    });
  });
});

describe('POST /lti/launch', () => {
  it('opens the default activity when Canvas sends no custom parameter', async () => {
    await withDefaultActivity('sim-sales-process', async () => {
      const r = await launch();
      expect(r.status).toBe(302);
      // A launch lands on the landing page, which passes straight on to the
      // activity when it is not in a frame (see landing.test.ts).
      expect(r.headers.get('location') ?? '').toContain('/landing?token=');
    });
  });

  it('fails when there is neither a custom parameter nor a default', async () => {
    await withDefaultActivity(undefined, async () => {
      expect((await launch()).status).toBe(400);
    });
  });

  it('keeps the activity the launch names instead of swapping in the default', async () => {
    await withDefaultActivity('sim-sales-process', async () => {
      const r = await launch({ activity_id: 'other-activity' });
      expect(r.status).toBe(302);
      const token = new URL(r.headers.get('location') ?? '').searchParams.get('token') ?? '';
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
      expect(payload.moduleId).toBe('other-activity');
    });
  });
});

// ── B0: the launch-claims observation line ───────────────────────────────────
// docs/work-packages/wp6-orchestration-testing-costs.md — one structured log
// event recording WHICH launch claims arrived, never their values.
describe('LTI_LAUNCH_CLAIMS logging', () => {
  const LINEITEM = 'https://canvas.example.test/api/lti/courses/1/line_items/9';
  const RETURN   = 'https://canvas.example.test/courses/1/assignments/2';

  it('records presence of AGS, presentation and custom claims — never values', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const r = await launch(
        { activity_id: 'sim-sales-process', secret_param: 'MUST_NOT_BE_LOGGED' },
        {
          'https://purl.imsglobal.org/spec/lti/claim/message_type': 'LtiResourceLinkRequest',
          'https://purl.imsglobal.org/spec/lti/claim/launch_presentation': {
            document_target: 'iframe', return_url: RETURN,
          },
          'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': {
            lineitem: LINEITEM,
            scope: [
              'https://purl.imsglobal.org/spec/lti-ags/scope/score',
              'https://purl.imsglobal.org/spec/lti-ags/scope/lineitem',
              'https://unexpected.example.test/weird/scope',
            ],
          },
        });
      expect(r.status).toBe(302);

      const payload = claimsLogPayload(spy);
      expect(payload.hasLineitem).toBe(true);
      expect(payload.agsScopes).toEqual({
        lineitem: true, lineitemReadonly: false, score: true,
        resultReadonly: false, otherCount: 1,
      });
      expect(payload.hasReturnUrl).toBe(true);
      expect(payload.documentTarget).toBe('iframe');
      expect(payload.messageType).toBe('LtiResourceLinkRequest');
      expect(payload.customParamNames).toEqual(['activity_id', 'secret_param']);
      expect(payload.customParamOtherCount).toBe(0);
      expect(payload.lineitemOnPlatformHost).toBe(true);

      const printed = JSON.stringify(spy.mock.calls);
      expect(printed).not.toContain(LINEITEM);            // no addresses
      expect(printed).not.toContain(RETURN);
      expect(printed).not.toContain('MUST_NOT_BE_LOGGED'); // no custom values
      expect(printed).not.toContain('student-sub-1');      // no student id
      expect(printed).not.toContain('canvas.example.test');// no platform address
    } finally {
      spy.mockRestore();
    }
  });

  it('reports absence cleanly when Canvas sends none of the grade claims', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await withDefaultActivity('sim-sales-process', async () => {
        const r = await launch({ activity_id: 'sim-sales-process' });
        expect(r.status).toBe(302);
      });
      const payload = claimsLogPayload(spy);
      expect(payload.hasLineitem).toBe(false);
      expect(payload.agsScopes.otherCount).toBe(0);
      expect(payload.agsScopes.score).toBe(false);
      expect(payload.hasReturnUrl).toBe(false);
      expect(payload.customParamNames).toEqual(['activity_id']);
      expect(payload.lineitemOnPlatformHost).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('cannot be made to log arbitrary text by a hostile token', async () => {
    // The token is unverified, so every "value-shaped" field is attacker
    // controlled. Inject strings that would be dangerous if echoed: a fake log
    // line, an address, and an over-long param name. None may reach the log.
    const injected = 'INJECTED_LOG_LINE do not log this';
    const evilParam = `bad${'x'.repeat(200)}`;
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const r = await launch(
        { activity_id: 'sim-sales-process', [evilParam]: 'v', 'has space': 'v' },
        {
          'https://purl.imsglobal.org/spec/lti/claim/message_type': injected,
          'https://purl.imsglobal.org/spec/lti/claim/launch_presentation': {
            document_target: injected, return_url: 'https://evil.example.test/x',
          },
          'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint': {
            lineitem: 'not a url at all',
            scope: injected,   // not even an array
          },
        });
      expect(r.status).toBe(302);

      const payload = claimsLogPayload(spy);
      expect(payload.documentTarget).toBe('other');
      expect(payload.messageType).toBe('other');
      expect(payload.hasLineitem).toBe(true);            // presence still reported
      expect(payload.lineitemOnPlatformHost).toBeNull(); // unparseable → null
      expect(payload.agsScopes.score).toBe(false);       // non-array scope ignored
      expect(payload.customParamNames).toContain('<invalid>');

      const printed = JSON.stringify(spy.mock.calls);
      expect(printed).not.toContain(injected);
      expect(printed).not.toContain(evilParam);
      expect(printed).not.toContain('evil.example.test');
      expect(printed).not.toContain('has space');
    } finally {
      spy.mockRestore();
    }
  });
});
