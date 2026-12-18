/**
 * toolKeyJwks.test.ts — GET /.well-known/jwks.json serves the tool's PUBLIC key.
 *
 * Canvas can fetch our public key from this address (the developer key's
 * Public JWK URL). The empty placeholder it replaces made Canvas answer
 * KidNotFound for every kid. Guarantees:
 *   1. It serves one RSA key made only of public members, derived from
 *      LTI_PRIVATE_KEY; no private field appears, whatever the PEM held.
 *   2. The served key verifies a token signed with the private key, found by
 *      its kid, the way Canvas will use it.
 *   3. The kid served is the kid the grade client puts in its assertion, for
 *      the default, a set LTI_KEY_ID and LTI_KEY_ID=none.
 *   4. A missing, unreadable or non-RSA key answers 503, never an empty set.
 *
 * Ephemeral port, no AWS, no Canvas.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { calculateJwkThumbprint, createLocalJWKSet, decodeProtectedHeader, jwtVerify, SignJWT, importPKCS8 } from 'jose';

process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';
process.env.SESSION_JWT_SECRET = 'tool-key-jwks-test-secret';
process.env.CAP_LOCAL_DB_FILE  = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'cap-toolkey-test-')), 'db.json');
process.env.CANVAS_MODE        = 'live';

const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth'];

const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const rsaPem = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const rsaPrivateJwk = rsa.privateKey.export({ format: 'jwk' }) as any;
const rsaPublicJwk  = rsa.publicKey.export({ format: 'jwk' }) as any;
const ecPem = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  .privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

let server: Server;
let base: string;

beforeAll(async () => {
  const { app } = await import('../app');
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server?.close(); });

beforeEach(() => {
  process.env.LTI_PRIVATE_KEY = rsaPem;
  delete process.env.LTI_KEY_ID;
});

const getKeys = async () => {
  const r = await fetch(`${base}/.well-known/jwks.json`);
  return { status: r.status, cache: r.headers.get('cache-control'), text: await r.text() };
};

describe('the served key', () => {
  it('is one RSA key made of public members only', async () => {
    const { status, cache, text } = await getKeys();
    expect(status).toBe(200);
    expect(cache).toContain('max-age');
    const body = JSON.parse(text);
    expect(body.keys).toHaveLength(1);
    const key = body.keys[0];
    expect(key).toMatchObject({ kty: 'RSA', n: rsaPublicJwk.n, e: rsaPublicJwk.e, alg: 'RS256', use: 'sig' });
    for (const member of PRIVATE_MEMBERS) expect(key, `private member ${member}`).not.toHaveProperty(member);
    // The private exponent must not appear anywhere in the response text.
    expect(text).not.toContain(rsaPrivateJwk.d);
  });

  it('defaults to the thumbprint kid and verifies a token signed with the private key', async () => {
    const body = JSON.parse((await getKeys()).text);
    const kid = await calculateJwkThumbprint(rsaPublicJwk);
    expect(body.keys[0].kid).toBe(kid);

    const jwt = await new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid })
      .setIssuer('client').setExpirationTime('5m').sign(await importPKCS8(rsaPem, 'RS256'));
    const { payload } = await jwtVerify(jwt, createLocalJWKSet(body));
    expect(payload.iss).toBe('client');
  });
});

describe('the kid', () => {
  it('is LTI_KEY_ID when set', async () => {
    process.env.LTI_KEY_ID = 'f6658d71-00fa-4c4c-946a-0aa88d73f191';
    expect(JSON.parse((await getKeys()).text).keys[0].kid).toBe('f6658d71-00fa-4c4c-946a-0aa88d73f191');
  });

  it('is left out when LTI_KEY_ID=none', async () => {
    process.env.LTI_KEY_ID = 'none';
    expect(JSON.parse((await getKeys()).text).keys[0]).not.toHaveProperty('kid');
  });

  // The kid in the published key set and the kid in the assertion must come from
  // one rule, or Canvas finds a key set that does not contain the kid we sign with.
  it.each([
    ['the default', undefined],
    ['a set LTI_KEY_ID', 'a-chosen-kid'],
    ['LTI_KEY_ID=none', 'none'],
  ])('matches the kid in the grade client assertion (%s)', async (_label, setting) => {
    if (setting === undefined) delete process.env.LTI_KEY_ID; else process.env.LTI_KEY_ID = setting;

    let sentKid: string | undefined = 'not-called';
    const fake = http.createServer((req, res) => {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => {
        const assertion = new URLSearchParams(body).get('client_assertion')!;
        sentKid = decodeProtectedHeader(assertion).kid;
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
    });
    await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
    try {
      const fakeBase = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
      process.env.LTI_CLIENT_ID = 'client';
      process.env.LTI_TOKEN_URL = `${fakeBase}/token`;
      process.env.LTI_GRADE_HOST_ALLOWLIST = '127.0.0.1';
      vi.resetModules();
      const { postGradeToCanvas } = await import('../services/grade/gradeService');
      await expect(postGradeToCanvas({ sessionId: 's', agsEndpoint: `${fakeBase}/li/1`, ltiSub: 'u' }, 1)).rejects.toBeTruthy();
    } finally { fake.close(); }

    const served = JSON.parse((await getKeys()).text).keys[0].kid;
    expect(served).toBe(sentKid);
  });
});

describe('when there is no usable key', () => {
  it('answers 503, not an empty key set, when LTI_PRIVATE_KEY is missing', async () => {
    delete process.env.LTI_PRIVATE_KEY;
    const { status, text } = await getKeys();
    expect(status).toBe(503);
    expect(text).not.toContain('"keys"');
  });

  it('answers 503 for an unreadable key and for a non-RSA key', async () => {
    process.env.LTI_PRIVATE_KEY = 'not a key';
    expect((await getKeys()).status).toBe(503);
    process.env.LTI_PRIVATE_KEY = ecPem;
    expect((await getKeys()).status).toBe(503);
    // With a kid set there is no thumbprint step to fail first: the RSA check itself must refuse.
    process.env.LTI_KEY_ID = 'a-chosen-kid';
    expect((await getKeys()).status).toBe(503);
  });
});
