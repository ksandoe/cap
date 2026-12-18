/**
 * toolKey.ts — the tool's own public key, as Canvas needs to see it.
 *
 * Grade return works like this: CAP signs a short assertion with its PRIVATE
 * key (LTI_PRIVATE_KEY, from Secrets Manager); Canvas checks the signature with
 * the matching PUBLIC key it holds for the developer key. Canvas can hold that
 * public key two ways: pasted in (Public JWK) or fetched from a web address
 * (Public JWK URL). This module serves the address: GET /.well-known/jwks.json.
 *
 * Two rules:
 *   - Only public members are ever published. The public key is derived from
 *     the private key and reduced to kty/n/e, so no private field can leak
 *     whatever format the PEM was in.
 *   - The kid we publish is the kid the grade client puts in its assertion
 *     (resolveKid is the single rule for both), so the two cannot drift apart.
 *     LTI_KEY_ID wins; "none" publishes no kid (the experiment setting); the
 *     default is the JWK thumbprint.
 *
 * A missing or unreadable key answers 503, never an empty key set: an empty
 * set is what made Canvas answer KidNotFound for every kid.
 */
import crypto from 'crypto';
import type { Request, Response } from 'express';
import { calculateJwkThumbprint, type JWK } from 'jose';

/** The public half of an RSA private key (PEM), reduced to kty, n and e. */
export function publicJwkFromPrivatePem(pem: string): JWK {
  const exported = crypto.createPublicKey(crypto.createPrivateKey(pem)).export({ format: 'jwk' }) as JWK;
  if (exported.kty !== 'RSA' || !exported.n || !exported.e) throw new Error('not an RSA key');
  return { kty: 'RSA', n: exported.n, e: exported.e };
}

/** The kid named in the client assertion and published in the key set. */
export async function resolveKid(publicJwk: JWK): Promise<string | undefined> {
  const raw = process.env.LTI_KEY_ID;
  if (raw === 'none') return undefined;
  return raw || calculateJwkThumbprint(publicJwk);
}

export async function toolJwksHandler(_req: Request, res: Response): Promise<void> {
  const pem = process.env.LTI_PRIVATE_KEY;
  if (!pem) {
    console.error('TOOL_JWKS_UNAVAILABLE reason=not_configured');
    res.status(503).json({ error: 'TOOL_KEY_NOT_CONFIGURED' });
    return;
  }
  try {
    const jwk = publicJwkFromPrivatePem(pem);
    const kid = await resolveKid(jwk);
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ keys: [{ ...jwk, ...(kid ? { kid } : {}), alg: 'RS256', use: 'sig' }] });
  } catch {
    console.error('TOOL_JWKS_UNAVAILABLE reason=unreadable');
    res.status(503).json({ error: 'TOOL_KEY_UNREADABLE' });
  }
}
