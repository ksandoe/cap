/**
 * fakePlatform.ts — a stand-in for Canvas in tests: an RSA signing key, a key-set server on
 * this machine, and helpers that log in and launch the way Canvas does. No real Canvas.
 *
 * Call setPlatformEnv() BEFORE importing the app, then startKeyServer() in beforeAll.
 */
import http from 'http';
import type { AddressInfo } from 'net';
import { SignJWT, generateKeyPair, exportJWK, type JWK } from 'jose';

export const PLATFORM   = 'https://canvas.example.test';
export const CLIENT     = 'test-client-id';
export const DEPLOYMENT = 'test-deployment-1';
export const AUTH_URL   = 'https://platform.example.test/api/lti/authorize_redirect';
export const REDIRECT   = 'https://tool.example.test/lti/launch';
export const SUB        = 'student-sub-1';
export const HINT       = 'canvas-user-hint-12345';

export const CLAIM = {
  deployment:   'https://purl.imsglobal.org/spec/lti/claim/deployment_id',
  messageType:  'https://purl.imsglobal.org/spec/lti/claim/message_type',
  version:      'https://purl.imsglobal.org/spec/lti/claim/version',
  resourceLink: 'https://purl.imsglobal.org/spec/lti/claim/resource_link',
  context:      'https://purl.imsglobal.org/spec/lti/claim/context',
  custom:       'https://purl.imsglobal.org/spec/lti/claim/custom',
  roles:        'https://purl.imsglobal.org/spec/lti/claim/roles',
} as const;

/** LTI role URIs as Canvas sends them. */
export const ROLE = {
  instructor: 'http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor',
  ta:         'http://purl.imsglobal.org/vocab/lis/v2/membership/Instructor#TeachingAssistant',
  designer:   'http://purl.imsglobal.org/vocab/lis/v2/membership#ContentDeveloper',
  learner:    'http://purl.imsglobal.org/vocab/lis/v2/membership#Learner',
  instAdmin:  'http://purl.imsglobal.org/vocab/lis/v2/institution/person#Administrator',
  user:       'http://purl.imsglobal.org/vocab/lis/v2/system/person#User',
} as const;

type Key = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

/** The launch settings the server reads. The key-set address is filled in by startKeyServer. */
export function setPlatformEnv(): void {
  process.env.LTI_PLATFORM_URL  = PLATFORM;
  process.env.LTI_CLIENT_ID     = CLIENT;
  process.env.LTI_DEPLOYMENT_ID = DEPLOYMENT;
  process.env.LTI_OIDC_AUTH_URL = AUTH_URL;
  process.env.LTI_REDIRECT_URI  = REDIRECT;
}

export interface KeyServer {
  url: string;
  key: Key;
  kid: string;
  /** How many times the server's key set was fetched. */
  fetches: () => number;
  /** Serve a new signing key (and only it) from now on, as Canvas does when it rotates keys. */
  rotate: () => Promise<void>;
  /** Make the key set answer 500 (true) or work again (false). */
  fail: (on: boolean) => void;
  close: () => Promise<void>;
}

export async function startKeyServer(): Promise<KeyServer> {
  let kid = 'platform-key-1';
  let pair = await generateKeyPair('RS256');
  let jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid, alg: 'RS256', use: 'sig' };
  let failing = false;
  let count = 0;
  const server = http.createServer((req, res) => {
    count++;
    if (failing) { res.writeHead(500); res.end('down'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks`;
  process.env.LTI_PLATFORM_JWKS_URL = url;
  const ks: KeyServer = {
    url, key: pair.privateKey, kid,
    fetches: () => count,
    rotate: async () => {
      kid = `platform-key-${Date.now()}`;
      pair = await generateKeyPair('RS256');
      jwk = { ...(await exportJWK(pair.publicKey)), kid, alg: 'RS256', use: 'sig' };
      ks.key = pair.privateKey; ks.kid = kid;
    },
    fail: on => { failing = on; },
    close: () => new Promise<void>(r => server.close(() => r())),
  };
  return ks;
}

/** Start a login the way Canvas does; returns the state and nonce CAP issued. */
export async function login(base: string): Promise<{ state: string; nonce: string }> {
  const r = await fetch(`${base}/lti/oidc/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ iss: PLATFORM, login_hint: HINT }).toString(),
  });
  if (r.status !== 302) throw new Error(`login answered ${r.status}`);
  const p = new URL(r.headers.get('location') ?? '').searchParams;
  return { state: p.get('state') ?? '', nonce: p.get('nonce') ?? '' };
}

export interface TokenOptions {
  key?: Key; kid?: string; alg?: string;
  iss?: string; aud?: string | string[];
  iat?: number; exp?: number;
}

/** A launch token as Canvas would sign it. A claim set to undefined is left out. */
export async function idToken(ks: KeyServer, nonce: string | undefined, claims: Record<string, unknown> = {}, opts: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const all: Record<string, unknown> = {
    sub: SUB,
    nonce,
    [CLAIM.deployment]:   DEPLOYMENT,
    [CLAIM.messageType]:  'LtiResourceLinkRequest',
    [CLAIM.version]:      '1.3.0',
    [CLAIM.resourceLink]: { id: 'link-1' },
    [CLAIM.context]:      { id: 'ctx-1' },
    ...claims,
  };
  for (const k of Object.keys(all)) if (all[k] === undefined) delete all[k];
  const jwt = new SignJWT(all)
    .setProtectedHeader({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? ks.kid })
    .setIssuer(opts.iss ?? PLATFORM)
    .setAudience(opts.aud ?? CLIENT)
    .setIssuedAt(opts.iat ?? now)
    .setExpirationTime(opts.exp ?? now + 300);
  return jwt.sign(opts.key ?? ks.key);
}

export const postLaunch = (base: string, fields: Record<string, string>) => fetch(`${base}/lti/launch`, {
  method: 'POST', redirect: 'manual',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
});

/** Log in, sign a launch token for that login, and post it: one complete, valid launch. */
export async function launch(base: string, ks: KeyServer, claims: Record<string, unknown> = {}, opts: TokenOptions = {}) {
  const { state, nonce } = await login(base);
  return postLaunch(base, { id_token: await idToken(ks, nonce, claims, opts), state });
}
