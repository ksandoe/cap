/**
 * DevLaunchPage.tsx — Canvas launchpad (dev/demo entry point).
 *
 * In production, students arrive via a Canvas LTI 1.3 launch and never see
 * this page. While campus LTI registration is pending, this page simulates
 * the Canvas side of the flow: pick a persona (each maps to a stable
 * canvasUuid, so resume/retry behavior is demoable), pick a module, and
 * "launch" — the backend creates or resumes a session and redirects into
 * the student wizard exactly as a real LTI launch does.
 *
 * Available when the backend exposes /dev/* (local dev, or a demo build
 * with ENABLE_DEV_ROUTES=true). Where it doesn't (production), the site's front page says
 * to open CAP from Canvas instead (pre-launch review list row 52).
 */
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { API_BASE } from '../services/api';
import { APP_VERSION } from '@cap/shared';

interface Module { moduleId: string; moduleTitle: string }

const PERSONAS = [
  { key: 'alex',  label: 'Alex Rivera' },
  { key: 'blair', label: 'Blair Chen' },
  { key: 'casey', label: 'Casey Okafor' },
];

export function DevLaunchPage() {
  const location = useLocation();
  const notice = (location.state as any)?.notice
    ?? (new URLSearchParams(location.search).get('notice') === 'session-expired'
          ? 'Your previous session expired — pick a persona and relaunch.'
          : undefined);
  const [persona,  setPersona]  = useState(PERSONAS[0].key);
  const [modules,  setModules]  = useState<Module[] | null>(null);
  const [loadErr,  setLoadErr]  = useState(false);
  const [off,      setOff]      = useState(false);   // no launchpad on this server (production)
  const [instructorPreview, setInstructorPreview] = useState(false);

  // "Preview as a Canvas assignment": show the landing page inside a frame on this page,
  // the way Canvas frames an assignment launch. The landing page asks its host to
  // resize the frame with the standard LTI message, which is handled here too.
  const [framedPreview, setFramedPreview] = useState(false);
  const [framedUrl, setFramedUrl]         = useState<string | null>(null);
  const [frameHeight, setFrameHeight]     = useState(420);
  const frameRef = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      // Only our own frame may resize it, and only to a real number.
      if (e.source !== frameRef.current?.contentWindow) return;
      if (e.data?.subject === 'lti.frameResize' && Number.isFinite(e.data.height))
        setFrameHeight(Math.max(200, Math.min(2000, Math.ceil(e.data.height))));
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Simulated "Canvas grade column": keys CAP returned on prior launches,
  // stored per persona+module in localStorage by LaunchPage. Passing the
  // key back on relaunch exercises the identity-free resume path.
  const storedKey = (moduleId: string) => {
    try { return localStorage.getItem(`cap-canvas-key:${persona}:${moduleId}`); }
    catch { return null; }
  };

  useEffect(() => {
    fetch(`${API_BASE}/dev/modules`)
      .then(r => r.ok ? r.json() : Promise.reject(r.status))
      .then(d => setModules(d.modules))
      .catch(status => (status === 404 ? setOff(true) : setLoadErr(true)));
  }, []);

  // A production server has no launchpad: students only ever arrive from Canvas.
  if (off) {
    return (
      <div style={{ padding: 48, maxWidth: 640, margin: '0 auto', fontFamily: 'sans-serif' }}>
        <h1 style={{ color: '#1D4E8C', fontSize: 24 }}>Conversational Assessment Platform</h1>
        <p style={{ lineHeight: 1.6 }}>
          Activities open from your Canvas course. Go to the assignment in Canvas and open it from there.
        </p>
      </div>
    );
  }

  return (
    <div style={{ padding: 48, maxWidth: 640, margin: '0 auto', fontFamily: 'sans-serif' }}>
      <header style={{ borderBottom: '3px solid #1D4E8C', paddingBottom: 12, marginBottom: 24 }}>
        <div style={{ fontSize: 13, color: '#888', letterSpacing: 1, textTransform: 'uppercase' }}>
          Canvas course (simulated)
        </div>
        <h1 style={{ margin: '4px 0 0', color: '#1D4E8C', fontSize: 26 }}>
          MINS 301 — Corporate Technology Integration
        </h1>
      </header>

      {notice && (
        <p style={{ padding: '10px 14px', background: '#fdf3d7', border: '1px solid #e0c97f',
                    borderRadius: 6, fontSize: 13, color: '#6b5308', marginBottom: 20 }}>
          {notice}
        </p>
      )}

      <section style={{ marginBottom: 28 }}>
        <label htmlFor="persona" style={{ fontWeight: 600, fontSize: 14, color: '#333' }}>
          Signed in as
        </label>
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          {PERSONAS.map(p => (
            <button
              key={p.key}
              onClick={() => setPersona(p.key)}
              style={{
                padding: '8px 16px', borderRadius: 20, cursor: 'pointer',
                border: persona === p.key ? '2px solid #1D4E8C' : '1px solid #ccc',
                background: persona === p.key ? '#e8f0fa' : '#fff',
                fontWeight: persona === p.key ? 700 : 400,
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
        <p style={{ fontSize: 13, color: '#777', marginTop: 8 }}>
          Each persona has its own session — relaunching a module resumes
          where that persona left off.
        </p>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#555', marginTop: 10, cursor: 'pointer' }}>
          <input type="checkbox" checked={instructorPreview}
                 onChange={e => setInstructorPreview(e.target.checked)} />
          Instructor preview — show rubric scores on the summary page
          <span style={{ color: '#999' }}>(testing only — students never see this)</span>
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#555', marginTop: 10, cursor: 'pointer' }}>
          <input type="checkbox" checked={framedPreview}
                 onChange={e => { setFramedPreview(e.target.checked); if (!e.target.checked) setFramedUrl(null); }} />
          Preview as a Canvas assignment — open the landing page inside a frame on this page
        </label>
      </section>

      <section>
        <h2 style={{ fontSize: 17, color: '#333' }}>Modules</h2>

        {loadErr && (
          <p style={{ color: '#a33' }}>
            Could not reach the backend. Is <code>npm run dev</code> running?
          </p>
        )}
        {modules?.length === 0 && (
          <p style={{ color: '#666' }}>No active modules found.</p>
        )}

        {(modules ?? []).map(m => (
          <div
            key={m.moduleId}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '14px 18px', border: '1px solid #ddd', borderRadius: 8,
              marginBottom: 10, background: '#fff',
            }}
          >
            <div>
              <div style={{ fontWeight: 600 }}>{m.moduleTitle}</div>
              <div style={{ fontSize: 13, color: '#777' }}>
                Assignment · launches external tool
                {storedKey(m.moduleId) && (
                  <span
                    title="Canvas is holding an opaque resume key for this persona's in-progress session (the hidden grade-column field in production). Launching will resume where they left off."
                    style={{ marginLeft: 8, padding: '1px 8px', borderRadius: 10,
                             background: '#eef3ea', color: '#4a6b2f', fontSize: 11,
                             border: '1px solid #c8dcc0', cursor: 'help' }}>
                    session in progress — relaunch resumes
                  </span>
                )}
              </div>
            </div>
            <a
              href={`${API_BASE}/dev/launch?moduleId=${encodeURIComponent(m.moduleId)}&persona=${persona}` +
                    (storedKey(m.moduleId) ? `&key=${storedKey(m.moduleId)}` : '') +
                    (instructorPreview ? '&instructor=1' : '')}
              onClick={e => {
                if (!framedPreview) return;
                e.preventDefault();
                setFramedUrl(`${e.currentTarget.getAttribute('href')}&landing=1`);
              }}
              style={{
                padding: '9px 18px', background: '#1D4E8C', color: '#fff',
                borderRadius: 6, textDecoration: 'none', fontWeight: 600,
                fontSize: 14, whiteSpace: 'nowrap',
              }}
            >
              Launch →
            </a>
          </div>
        ))}

        {modules === null && !loadErr && (
          <p style={{ color: '#888' }}>Loading modules…</p>
        )}
      </section>

      {framedUrl && (
        <section style={{ marginTop: 24 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 style={{ fontSize: 17, color: '#333', margin: 0 }}>Simulated Canvas assignment page</h2>
            <button type="button" onClick={() => setFramedUrl(null)}
              style={{ border: '1px solid #ccc', background: '#fff', borderRadius: 4, padding: '4px 10px', fontSize: 12 }}>
              Close frame
            </button>
          </div>
          <iframe ref={frameRef} key={framedUrl} title="Simulated Canvas assignment frame" src={framedUrl}
            style={{ width: '100%', height: frameHeight + 2 /* the 1px border on each side */, border: '1px solid #ccc', borderRadius: 6,
              background: '#fff', marginTop: 10 }} />
        </section>
      )}

      <p style={{ fontSize: 12, color: '#999', marginTop: 32 }}>
        Demo launchpad — replaces Canvas while LTI registration is pending.
        The launch itself exercises the real session pipeline.
      </p>
      <p style={{ fontSize: 11, color: '#bbb' }}>CAP v{APP_VERSION}</p>
    </div>
  );
}
