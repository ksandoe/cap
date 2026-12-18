/**
 * gradeClient.test.ts — The B4 AGS client against a fake Canvas
 * (work package 6 B4, decision note §7a).
 *
 * A small HTTP server stands in for Canvas: it answers the token request only
 * after checking the client_assertion signature against the PUBLIC half of a
 * throwaway key pair (the private half is exported to LTI_PRIVATE_KEY as a
 * test PEM — never the real dev key), and it emulates the score overwrite that
 * makes a second post to the same user and line item replace the first.
 *
 * Guarantees, per Kent's test list:
 *   1. A good post: right token call (form fields, signed assertion, aud),
 *      right score call (/scores appended, score content type, body fields).
 *   2. The token is cached: two posts need one token call.
 *   3. An expired token: a 401 on the score post earns one fresh token + retry.
 *   4. A refused post: Canvas's status is carried in a GradeError('post').
 *   5. A bad address: a line item host outside the allowlist is refused with
 *      'lineitem-host' and NOTHING is sent — not even the token request.
 *   6. A network error surfaces as a failure, not a swallowed result.
 *   7. Posting twice overwrites: the fake Canvas holds one score per user.
 *   8. No line item and stub mode both send nothing.
 *
 * No AWS, no real Canvas, no real key.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';
import { calculateJwkThumbprint, decodeProtectedHeader, exportJWK, exportPKCS8,
         generateKeyPair, importJWK, jwtVerify } from 'jose';

const CLIENT_ID = 'cap-test-client';

type PostedScore = { userId: string; scoreGiven: number; auth: string; contentType: string };
const posted = new Map<string, PostedScore>();

let tokenCalls = 0;
let scoreCalls = 0;
let lastScorePath = '';
let scoreBehavior: 'ok' | '401-then-ok' | 'refused' = 'ok';
let tokenBehavior: 'ok' | 'refused' = 'ok';
let badAssertion: string | null = null;
let lastAssertion: { header: any; claims: any } | null = null;

let publicKeyJwk: any;
let privateKeyPem: string;
let publicKey: Awaited<ReturnType<typeof importJWK>>;
let canvas: http.Server;
let canvasBase: string;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise(resolve => {
    let data = '';
    req.on('data', c => (data += c));
    req.on('end', () => resolve(data));
  });
}

const TOKEN_PATH = '/login/oauth2/token';

async function handleToken(req: http.IncomingMessage, res: http.ServerResponse) {
  tokenCalls++;
  if (tokenBehavior === 'refused') {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'invalid_request', error_description: 'JSON::JWK::Set::KidNotFound' }));
  }
  const fields = new URLSearchParams(await readBody(req));
  const problems: string[] = [];
  if (fields.get('grant_type') !== 'client_credentials') problems.push('grant_type');
  if (fields.get('client_assertion_type') !== 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer')
    problems.push('client_assertion_type');
  if (fields.get('scope') !== 'https://purl.imsglobal.org/spec/lti-ags/scope/score') problems.push('scope');
  const assertion = fields.get('client_assertion');
  if (!assertion) problems.push('client_assertion');
  if (problems.length) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'invalid_request', fields: problems }));
  }
  try {
    lastAssertion = {
      header: decodeProtectedHeader(assertion!),
      // Verify against the stored key directly — a kid the set doesn't know
      // still gets tried, like Canvas may do with the one key it holds.
      claims: (await jwtVerify(assertion!, publicKey, { audience: `${canvasBase}${TOKEN_PATH}` })).payload,
    };
  } catch (err) {
    badAssertion = String(err);
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'invalid_client' }));
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ access_token: `canvas-token-${tokenCalls}`, token_type: 'Bearer', expires_in: 3600 }));
}

async function handleScore(req: http.IncomingMessage, res: http.ServerResponse) {
  scoreCalls++;
  lastScorePath = req.url ?? '';
  if (scoreBehavior === 'refused') {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ errors: [{ message: 'insufficient permissions' }] }));
  }
  const auth = String(req.headers.authorization ?? '');
  if (scoreBehavior === '401-then-ok' && auth.endsWith('-1')) {
    res.writeHead(401); return res.end('expired');
  }
  if (!auth.startsWith('Bearer canvas-token-')) {
    res.writeHead(401); return res.end('bad token');
  }
  const body = JSON.parse(await readBody(req));
  // AGS semantics: a score for the same user and line item overwrites.
  posted.set(body.userId, {
    userId: body.userId, scoreGiven: body.scoreGiven,
    auth, contentType: String(req.headers['content-type']),
  });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('{}');
}

beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  publicKeyJwk = await exportJWK(pair.publicKey);
  publicKeyJwk.kid = await calculateJwkThumbprint(publicKeyJwk);
  privateKeyPem = await exportPKCS8(pair.privateKey);
  publicKey = await importJWK(publicKeyJwk);

  canvas = http.createServer((req, res) => {
    const path = req.url ? new URL(req.url, 'http://x').pathname : '';
    if (req.method === 'POST' && req.url === TOKEN_PATH) return void handleToken(req, res);
    if (req.method === 'POST' && path.endsWith('/scores')) return void handleScore(req, res);
    res.writeHead(404); res.end();
  });
  await new Promise<void>(r => canvas.listen(0, '127.0.0.1', r));
  canvasBase = `http://127.0.0.1:${(canvas.address() as AddressInfo).port}`;
});

afterAll(() => { canvas?.close(); });

beforeEach(() => {
  posted.clear();
  tokenCalls = 0;
  scoreCalls = 0;
  scoreBehavior = 'ok';
  tokenBehavior = 'ok';
  badAssertion = null;
  lastAssertion = null;
  vi.resetModules();
  process.env.CANVAS_MODE             = 'live';
  process.env.LTI_PRIVATE_KEY         = privateKeyPem;
  process.env.LTI_CLIENT_ID           = CLIENT_ID;
  process.env.LTI_TOKEN_URL           = `${canvasBase}${TOKEN_PATH}`;
  process.env.LTI_GRADE_HOST_ALLOWLIST = '127.0.0.1';
  delete process.env.LTI_KEY_ID;
});

async function client() {
  return await import('../services/grade/gradeService');
}
const session = (over: Record<string, unknown> = {}) => ({
  sessionId: 'sess-1',
  agsEndpoint: `${canvasBase}/api/lti/courses/9/line_items/3`,
  ltiSub: 'learner-sub-1',
  ...over,
});

describe('a good post', () => {
  it('fetches a signed token, posts to /scores, and returns', async () => {
    const { postGradeToCanvas } = await client();
    await postGradeToCanvas(session(), 1.0);

    expect(tokenCalls).toBe(1);
    expect(scoreCalls).toBe(1);
    expect(badAssertion).toBeNull();
    // The assertion: iss/sub = client ID, aud = the token address used, kid + jti present.
    expect(lastAssertion?.claims.iss).toBe(CLIENT_ID);
    expect(lastAssertion?.claims.sub).toBe(CLIENT_ID);
    expect(lastAssertion?.claims.aud).toBe(`${canvasBase}${TOKEN_PATH}`);
    expect(lastAssertion?.claims.jti).toBeTruthy();
    expect(lastAssertion?.header.kid).toBe(publicKeyJwk.kid);
    // The score went to the line item with /scores appended before any query string.
    const score = posted.get('learner-sub-1');
    expect(score).toMatchObject({ userId: 'learner-sub-1', scoreGiven: 1.0 });
    expect(score?.auth).toBe('Bearer canvas-token-1');
    expect(score?.contentType).toContain('application/vnd.ims.lis.v1.score+json');
  });

  it('appends /scores before a query string, not after', async () => {
    const { postGradeToCanvas } = await client();
    await postGradeToCanvas(session({ agsEndpoint: `${canvasBase}/li/7?x=1` }), 1.0);
    expect(lastScorePath).toBe('/li/7/scores?x=1');
  });

  it('caches the token across posts until shortly before expiry', async () => {
    const { postGradeToCanvas } = await client();
    await postGradeToCanvas(session(), 1.0);
    await postGradeToCanvas(session({ sessionId: 'sess-2' }), 1.0);
    expect(tokenCalls).toBe(1);
    expect(scoreCalls).toBe(2);
  });
});

describe('the assertion kid', () => {
  it('defaults to the public key thumbprint', async () => {
    const { postGradeToCanvas } = await client();
    await postGradeToCanvas(session(), 1.0);
    expect(lastAssertion?.header.kid).toBe(publicKeyJwk.kid);
  });

  it('LTI_KEY_ID is sent verbatim', async () => {
    process.env.LTI_KEY_ID = 'f6658d71-00fa-4c4c-946a-0aa88d73f191';
    const { postGradeToCanvas } = await client();
    await postGradeToCanvas(session(), 1.0);
    expect(lastAssertion?.header.kid).toBe('f6658d71-00fa-4c4c-946a-0aa88d73f191');
  });

  it('LTI_KEY_ID=none omits the kid header entirely', async () => {
    process.env.LTI_KEY_ID = 'none';
    const { postGradeToCanvas } = await client();
    await postGradeToCanvas(session(), 1.0);
    expect(lastAssertion).toBeTruthy();
    expect('kid' in (lastAssertion!.header ?? {})).toBe(false);
  });

  it('a token failure carries the kid that was sent', async () => {
    tokenBehavior = 'refused';
    process.env.LTI_KEY_ID = 'f6658d71-00fa-4c4c-946a-0aa88d73f191';
    const { postGradeToCanvas } = await client();
    await expect(postGradeToCanvas(session(), 1.0)).rejects.toMatchObject({
      step: 'token', status: 400,
      kid: 'f6658d71-00fa-4c4c-946a-0aa88d73f191',
    });
    const { describeGradeFailure } = await import('../services/grade/gradeDiagnostics');
    expect(describeGradeFailure(await postGradeToCanvas(session(), 1.0).catch(e => e)).kid)
      .toBe('f6658d71-00fa-4c4c-946a-0aa88d73f191');
  });
});

describe('token expiry and refusal', () => {
  it('a 401 earns one fresh token and one retry', async () => {
    scoreBehavior = '401-then-ok';
    const { postGradeToCanvas } = await client();
    await postGradeToCanvas(session(), 1.0);
    expect(tokenCalls).toBe(2);
    expect(scoreCalls).toBe(2);
    expect(posted.get('learner-sub-1')?.auth).toBe('Bearer canvas-token-2');
  });

  it('a refused post surfaces as GradeError("post") with Canvas\'s status', async () => {
    scoreBehavior = 'refused';
    const { postGradeToCanvas } = await client();
    await expect(postGradeToCanvas(session(), 1.0)).rejects.toMatchObject({ step: 'post', status: 403 });
  });

  it('a failed token request surfaces as GradeError("token")', async () => {
    process.env.LTI_PRIVATE_KEY = 'not a pem';
    const { postGradeToCanvas } = await client();
    await expect(postGradeToCanvas(session(), 1.0)).rejects.toMatchObject({ step: 'token' });
    expect(scoreCalls).toBe(0);
  });
});

describe('the host allowlist', () => {
  it('refuses a line item on a host outside the allowlist and sends NOTHING', async () => {
    const { postGradeToCanvas } = await client();
    await expect(postGradeToCanvas(
      session({ agsEndpoint: 'https://evil.example.test/line_items/9' }), 1.0,
    )).rejects.toMatchObject({ step: 'lineitem-host' });
    expect(tokenCalls).toBe(0);   // the check runs before even the token request
    expect(scoreCalls).toBe(0);
  });

  it('refuses a non-https line item host outside loopback', async () => {
    process.env.LTI_GRADE_HOST_ALLOWLIST = 'canvas.example.test';
    const { postGradeToCanvas } = await client();
    await expect(postGradeToCanvas(
      session({ agsEndpoint: 'http://canvas.example.test/li/1' }), 1.0,
    )).rejects.toMatchObject({ step: 'lineitem-host' });
  });

  it('an unreadable grade address is refused the same way', async () => {
    const { postGradeToCanvas } = await client();
    await expect(postGradeToCanvas(session({ agsEndpoint: 'not a url' }), 1.0))
      .rejects.toMatchObject({ step: 'lineitem-host' });
  });
});

describe('network failure', () => {
  it('a connection failure is an error, not a silent result', async () => {
    // Find a port nothing listens on.
    const probe = http.createServer();
    await new Promise<void>(r => probe.listen(0, '127.0.0.1', r));
    const deadPort = (probe.address() as AddressInfo).port;
    probe.close();
    const { postGradeToCanvas } = await client();
    await expect(postGradeToCanvas(
      session({ agsEndpoint: `http://127.0.0.1:${deadPort}/li/1` }), 1.0,
    )).rejects.toMatchObject({ step: 'post' });
  });
});

describe('posting twice', () => {
  it('a second post to the same user and line item overwrites, not duplicates', async () => {
    const { postGradeToCanvas } = await client();
    await postGradeToCanvas(session(), 1.0);
    await postGradeToCanvas(session({ sessionId: 'sess-2' }), 1.0);
    expect(scoreCalls).toBe(2);
    const scores = [...posted.values()].filter(s => s.userId === 'learner-sub-1');
    expect(scores).toHaveLength(1);                       // one score cell, overwritten
  });
});

describe('nothing to send', () => {
  it('a launch with no line item posts nothing — and asks for no token', async () => {
    const { postGradeToCanvas } = await client();
    await postGradeToCanvas(session({ agsEndpoint: undefined }), 1.0);
    expect(tokenCalls).toBe(0);
    expect(scoreCalls).toBe(0);
  });

  it('stub mode logs and sends nothing', async () => {
    process.env.CANVAS_MODE = 'stub';
    const { postGradeToCanvas } = await client();
    await postGradeToCanvas(session(), 1.0);
    expect(tokenCalls).toBe(0);
    expect(scoreCalls).toBe(0);
  });
});
