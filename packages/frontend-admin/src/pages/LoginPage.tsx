/**
 * LoginPage.tsx
 *
 * Admin App sign-in: the person enters their email, we send a six-digit code to it, they type the
 * code. The same message is shown whether or not the address has an account, so the page never
 * reveals who does. What the person may do afterwards comes from the roles on their account.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { API_BASE } from '../services/api';
import { APP_VERSION } from '@cap/shared';

const field: React.CSSProperties = {
  width: '100%', padding: '8px 10px', border: '1px solid #ddd', borderRadius: 4, fontSize: 14, marginBottom: 16,
};
const label: React.CSSProperties = { display: 'block', fontSize: 13, color: '#444', marginBottom: 4 };

async function post(path: string, body: object) {
  const resp = await fetch(`${API_BASE}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, data };
}

export function LoginPage() {
  const [step, setStep]       = useState<'email' | 'code'>('email');
  const [email, setEmail]     = useState('');
  const [code, setCode]       = useState('');
  const [notice, setNotice]   = useState('');
  const [error, setError]     = useState('');
  const [loading, setLoading] = useState(false);
  const setAuth  = useAuthStore(s => s.setAuth);
  const navigate = useNavigate();

  async function requestCode(e?: React.FormEvent) {
    e?.preventDefault();
    setLoading(true); setError(''); setNotice('');
    try {
      const { ok, data } = await post('/admin/auth/request-code', { email });
      if (!ok) throw new Error(data?.error?.message ?? 'Could not send a code. Try again.');
      setNotice(data.message ?? 'If that address has an account, a sign-in code is on its way.');
      setCode('');
      setStep('code');
    } catch (err: any) {
      setError(err.message);
    } finally { setLoading(false); }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError('');
    try {
      const { ok, data } = await post('/admin/auth/verify-code', { email, code });
      if (!ok) throw new Error(data?.error?.message ?? 'That code is not valid or has expired.');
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
  const link: React.CSSProperties = {
    background: 'none', border: 'none', color: '#1e6b34', cursor: 'pointer', fontSize: 13, padding: 0, textDecoration: 'underline',
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f8f8f7' }}>
      <div style={{ background: '#fff', padding: 40, borderRadius: 8, boxShadow: '0 2px 12px rgba(0,0,0,0.08)', width: 360 }}>
        <h1 style={{ color: '#1e6b34', fontSize: 22, marginBottom: 8 }}>
          CAP Admin <span style={{ fontSize: 12, fontWeight: 400, color: '#999' }}>v{APP_VERSION}</span>
        </h1>

        {step === 'email' ? (
          <form onSubmit={requestCode}>
            <p style={{ color: '#888', fontSize: 14, marginBottom: 24 }}>
              Enter your email address and we will send you a sign-in code.
            </p>
            <label style={label} htmlFor="email">Email address</label>
            <input id="email" value={email} onChange={e => setEmail(e.target.value)}
              type="email" required autoFocus autoComplete="email" style={field} />
            {error && <p role="alert" style={{ color: '#8B2500', fontSize: 13, marginBottom: 12 }}>{error}</p>}
            <button type="submit" disabled={loading} style={button}>{loading ? 'Sending…' : 'Send code'}</button>
          </form>
        ) : (
          <form onSubmit={verify}>
            <p style={{ color: '#555', fontSize: 14, marginBottom: 16 }}>{notice}</p>
            <label style={label} htmlFor="code">Six-digit code</label>
            <input id="code" value={code} onChange={e => setCode(e.target.value)}
              inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7} required autoFocus
              style={{ ...field, letterSpacing: 4, fontSize: 18, textAlign: 'center' }} />
            {error && <p role="alert" style={{ color: '#8B2500', fontSize: 13, marginBottom: 12 }}>{error}</p>}
            <button type="submit" disabled={loading} style={button}>{loading ? 'Signing in…' : 'Sign in'}</button>
            <p style={{ fontSize: 13, color: '#888', marginTop: 16, marginBottom: 0 }}>
              <button type="button" style={link} disabled={loading} onClick={() => requestCode()}>Send a new code</button>
              {' · '}
              <button type="button" style={link} onClick={() => { setStep('email'); setError(''); setNotice(''); }}>Use a different address</button>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
