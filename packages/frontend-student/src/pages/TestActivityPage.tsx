/**
 * TestActivityPage.tsx — The lifecycle test activity's placeholder page.
 *
 * Opened in the new tab by the landing page, in place of the real activity, when the
 * launched module is the lifecycle test one (LaunchPage sends it here). The tester picks
 * what the "student" did, the server acts on the token's own session, and the tab closes.
 * It exists only on a server with TEST_ACTIVITY=on; elsewhere the server refuses the call
 * and this page says so. See docs/lifecycle-test-activity.md.
 */
import { useState } from 'react';
import { TEST_LIFECYCLE_MODULE_ID, type TestActivityAction } from '@cap/shared';
import { useSessionStore } from '../store/sessionStore';
import { api } from '../services/api';

interface Choice { action: TestActivityAction; label: string; hint: string }

const CHOICES: Choice[] = [
  { action: 'pass',        label: 'Passed / completed',
    hint: 'Posts a score of 1.0 to Canvas and ends the session. The landing page then says finished.' },
  { action: 'fail',        label: 'Completed, not passed',
    hint: 'Posts a score of 0.0 and ends the session.' },
  { action: 'in-progress', label: 'In progress',
    hint: 'Marks the session as started. The landing page then says "In progress".' },
  { action: 'reset',       label: 'Complete reset',
    hint: 'Deletes the session here, so the next click in Canvas starts fresh. Canvas\'s own gradebook is not changed.' },
];

/** The server's error text, or ours. The client throws "API error <status>: <json>". */
function describe(err: unknown): { code: string; message: string } {
  const text = err instanceof Error ? err.message : String(err);
  const brace = text.indexOf('{');
  try {
    const e = brace >= 0 ? JSON.parse(text.slice(brace))?.error : null;
    if (e?.code) return { code: e.code, message: e.message ?? e.code };
  } catch { /* not JSON */ }
  return { code: 'FAILED', message: text };
}

export function TestActivityPage() {
  const token    = useSessionStore(s => s.token);
  const moduleId = useSessionStore(s => s.moduleId);
  const [busy, setBusy]       = useState<TestActivityAction | null>(null);
  const [done, setDone]       = useState<string | null>(null);   // what happened, once finished
  const [problem, setProblem] = useState<string | null>(null);
  const [closeFailed, setCloseFailed] = useState(false);

  // Reached without a launch (a refresh drops the in-memory token) or on the wrong module.
  if (!token || moduleId !== TEST_LIFECYCLE_MODULE_ID) {
    return (
      <Shell>
        <h2 style={{ color: '#1D4E8C' }}>Open this from Canvas</h2>
        <p>This page needs a launch from Canvas, and only works for the lifecycle test activity.</p>
      </Shell>
    );
  }

  async function choose(c: Choice) {
    setBusy(c.action); setProblem(null);
    try {
      const r = await api.testActivity.act(c.action);
      // A failed grade post is the thing being tested. Do not close over it.
      if (r.gradePosted === false) {
        setProblem('The grade post FAILED. The session has ended. The function\'s CloudWatch log (GRADE_POST_FAILED) says why.');
        setDone(c.label);
        return;
      }
      const grade = r.score === undefined ? '' :
        r.simulated ? ` Score ${r.score.toFixed(1)} was only logged (CANVAS_MODE=stub), not sent.`
                    : ` Score ${r.score.toFixed(1)} was sent to Canvas.`;
      setDone(`${c.label}.${grade}`);
      // Browsers only let a script close a tab it opened, so this may do nothing.
      window.close();
      setTimeout(() => setCloseFailed(true), 400);
    } catch (err) {
      const e = describe(err);
      setProblem(e.code === 'TEST_ACTIVITY_DISABLED'
        ? 'The lifecycle test activity is switched off on this server (TEST_ACTIVITY is not "on").'
        : e.message);
    } finally {
      setBusy(null);
    }
  }

  const locked = busy !== null || done !== null;
  return (
    <Shell>
      <p style={{ background: '#FFF4CE', border: '1px solid #E6C84A', borderRadius: 4, padding: '6px 10px', fontSize: 13, margin: '0 0 16px' }}>
        <strong>TEST ACTIVITY.</strong> This stands in for the real activity so the launch, landing page and
        grade return can be tried quickly. Nothing here is real student work.
      </p>
      <h2 style={{ color: '#1D4E8C', marginTop: 0 }}>What did the student do?</h2>
      <p style={{ color: '#444' }}>Choose one. The tab closes afterwards.</p>

      <div style={{ display: 'grid', gap: 10 }}>
        {CHOICES.map(c => (
          <button key={c.action} onClick={() => choose(c)} disabled={locked}
            style={{ textAlign: 'left', padding: '10px 14px', borderRadius: 6, border: '1px solid #1D4E8C',
              background: '#fff', cursor: locked ? 'default' : 'pointer', opacity: locked ? 0.6 : 1 }}>
            <div style={{ fontWeight: 600, color: '#1D4E8C', fontSize: 15 }}>
              {busy === c.action ? 'Working…' : c.label}
            </div>
            <div style={{ fontSize: 13, color: '#555', marginTop: 2 }}>{c.hint}</div>
          </button>
        ))}
      </div>

      {problem && <p role="alert" style={{ color: '#B00020', marginTop: 16 }}>{problem}</p>}
      {done && (
        <p role="status" style={{ marginTop: 16 }}>
          Done: {done}
          {closeFailed && ' Your browser did not let this page close itself. Please close the tab yourself.'}
        </p>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: '32px 24px', maxWidth: 520, margin: '0 auto', fontFamily: 'sans-serif' }}>{children}</div>;
}
