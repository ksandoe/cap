import { describe, it, expect } from 'vitest';
import { challengeFor, authorizeUrl, logoutUrl, redirectUri } from './cognito';

const C = { domain: 'https://sign-in.example.test', clientId: 'client-1' };

describe('Cognito sign-in helpers', () => {
  it('computes the PKCE challenge as RFC 7636 appendix B does', async () => {
    expect(await challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('asks for the authorization code flow with S256, the openid and email scopes, and our state', () => {
    const u = new URL(authorizeUrl(C, 'https://admin.example.test/admin-app/auth/callback', 'st', 'ch'));
    expect(u.origin + u.pathname).toBe('https://sign-in.example.test/oauth2/authorize');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: 'code', client_id: 'client-1', redirect_uri: 'https://admin.example.test/admin-app/auth/callback',
      scope: 'openid email', state: 'st', code_challenge_method: 'S256', code_challenge: 'ch',
    });
  });

  it('builds the return address under the app base, and the sign-out address', () => {
    expect(redirectUri('https://admin.example.test', '/admin-app/')).toBe('https://admin.example.test/admin-app/auth/callback');
    const u = new URL(logoutUrl(C, 'https://admin.example.test/admin-app/login'));
    expect(u.origin + u.pathname).toBe('https://sign-in.example.test/logout');
    expect(u.searchParams.get('logout_uri')).toBe('https://admin.example.test/admin-app/login');
    expect(u.searchParams.get('client_id')).toBe('client-1');
  });
});
