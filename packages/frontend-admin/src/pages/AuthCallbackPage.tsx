/**
 * AuthCallbackPage.tsx — where Cognito sends the person back after signing in.
 * Trades the code for an ID token, gives it to CAP's server, and (if the person has an account)
 * stores the CAP token and goes home. Otherwise shows the reason, in words, with a way to retry.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { API_BASE } from '../services/api';
import { fetchAuthConfig, finishSignIn } from '../services/cognito';

export function AuthCallbackPage() {
  const [error, setError] = useState('');
  const started  = useRef(false);                  // React may run the effect twice in development; a code works once
  const setAuth  = useAuthStore(s => s.setAuth);
  const navigate = useNavigate();

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const c = await fetchAuthConfig();
        if (c.mode !== 'cognito') throw new Error('Sign-in is not set up on this server.');
        const idToken = await finishSignIn(c, window.location.search);
        const resp = await fetch(`${API_BASE}/admin/auth/cognito`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data?.error?.message ?? 'Sign-in failed. Try again.');
        setAuth(data.token, data.email, data.roles);
        navigate('/', { replace: true });
      } catch (err: any) {
        setError(err.message ?? 'Sign-in failed. Try again.');
      }
    })();
  }, [navigate, setAuth]);

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f8f8f7' }}>
      <div style={{ background: '#fff', padding: 40, borderRadius: 8, boxShadow: '0 2px 12px rgba(0,0,0,0.08)', width: 360 }}>
        {error ? (
          <>
            <p role="alert" style={{ color: '#8B2500', fontSize: 14, marginTop: 0 }}>{error}</p>
            <Link to="/login" style={{ color: '#1e6b34', fontSize: 14 }}>Back to sign in</Link>
          </>
        ) : (
          <p style={{ color: '#555', fontSize: 14, margin: 0 }}>Signing you in…</p>
        )}
      </div>
    </div>
  );
}
