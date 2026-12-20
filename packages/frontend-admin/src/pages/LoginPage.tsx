/**
 * LoginPage.tsx
 *
 * Admin App sign-in. In a deployed app the person goes to Amazon Cognito's sign-in page and comes
 * back to /auth/callback (services/cognito.ts). In local development, with no Cognito, they pick
 * one of the seeded people (the server offers this only when it runs against the local store).
 * What a person may do afterwards comes from the roles on their CAP account, not from Cognito.
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { API_BASE } from '../services/api';
import { fetchAuthConfig, startSignIn, type AuthConfig } from '../services/cognito';
import { APP_VERSION } from '@cap/shared';

const field: React.CSSProperties = {
  width: '100%', padding: '8px 10px', border: '1px solid #ddd', borderRadius: 4, fontSize: 14, marginBottom: 16,
};

export function LoginPage() {
  const [config, setConfig]   = useState<AuthConfig | null>(null);
  const [email, setEmail]     = useState('cap@cap.local');
  const [error, setError]     = useState('');
  const [loading, setLoading] = useState(false);
  const setAuth  = useAuthStore(s => s.setAuth);
  const navigate = useNavigate();

  useEffect(() => {
    fetchAuthConfig().then(setConfig, () => setError('Could not reach the server. Try again in a moment.'));
  }, []);

  async function goToCognito() {
    if (config?.mode !== 'cognito') return;
    setLoading(true); setError('');
    try { await startSignIn(config); }
    catch { setError('Could not start sign-in. Try again.'); setLoading(false); }
  }

  async function devSignIn(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError('');
    try {
      const resp = await fetch(`${API_BASE}/admin/auth/dev`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error?.message ?? 'Sign-in failed.');
      setAuth(data.token, data.email, data.roles);
      navigate('/');
    } catch (err: any) {
      setError(err.message);
    } finally { setLoading(false); }
  }

  const button: React.CSSProperties = {
    width: '100%', padding: '10px 0', background: '#1e6b34', color: '#fff', border: 'none', borderRadius: 4,
    fontSize: 15, cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.6 : 1,
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f8f8f7' }}>
      <div style={{ background: '#fff', padding: 40, borderRadius: 8, boxShadow: '0 2px 12px rgba(0,0,0,0.08)', width: 360 }}>
        <h1 style={{ color: '#1e6b34', fontSize: 22, marginBottom: 8 }}>
          CAP Admin <span style={{ fontSize: 12, fontWeight: 400, color: '#999' }}>v{APP_VERSION}</span>
        </h1>

        {config?.mode === 'cognito' && (
          <>
            <p style={{ color: '#888', fontSize: 14, marginBottom: 24 }}>
              Sign in with your CAP team account. You will be taken to a sign-in page and brought back here.
            </p>
            {error && <p role="alert" style={{ color: '#8B2500', fontSize: 13, marginBottom: 12 }}>{error}</p>}
            <button type="button" disabled={loading} style={button} onClick={goToCognito}>{loading ? 'Opening…' : 'Sign in'}</button>
          </>
        )}

        {config?.mode === 'dev' && (
          <form onSubmit={devSignIn}>
            <p style={{ color: '#888', fontSize: 14, marginBottom: 24 }}>
              Local development: choose a seeded person. (The deployed app signs in with Amazon Cognito instead.)
            </p>
            <label style={{ display: 'block', fontSize: 13, color: '#444', marginBottom: 4 }} htmlFor="email">Person</label>
            <input id="email" value={email} onChange={e => setEmail(e.target.value)} list="seeded"
              type="email" required autoComplete="off" style={field} />
            <datalist id="seeded">
              {['cap', 'admin', 'instructor', 'researcher', 'author'].map(n => <option key={n} value={`${n}@cap.local`} />)}
            </datalist>
            {error && <p role="alert" style={{ color: '#8B2500', fontSize: 13, marginBottom: 12 }}>{error}</p>}
            <button type="submit" disabled={loading} style={button}>{loading ? 'Signing in…' : 'Sign in'}</button>
          </form>
        )}

        {config?.mode === 'unconfigured' && (
          <p role="alert" style={{ color: '#8B2500', fontSize: 14 }}>Sign-in is not set up on this server yet.</p>
        )}
        {!config && (error
          ? <p role="alert" style={{ color: '#8B2500', fontSize: 14 }}>{error}</p>
          : <p style={{ color: '#888', fontSize: 14 }}>Loading…</p>)}
      </div>
    </div>
  );
}
