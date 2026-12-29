/**
 * LandingPage.tsx — What a student sees when Canvas opens the activity inside its page.
 *
 * A Canvas assignment launches the tool in a frame on the assignment page, which is
 * too small to work in. This page lives in that frame: it says what the activity is,
 * where the student stands, and has a button that opens the activity in a new browser
 * tab with the whole window to use.
 *
 * Loaded as a whole window instead (the course navigation link, or an assignment set
 * to open in a new window) there is nothing to land on, so the page passes straight
 * through to the activity.
 *
 * URL shape: /landing?code=<one-time code>&phase=<1-4>[&key=…&persona=…] — the same as /launch.
 * No session token is ever in the address (work package 6, A3): this page exchanges the code once
 * for the token, holds it in memory, and takes the code out of the address. Not in a frame, it
 * passes the address on to /launch unchanged, which exchanges the code instead. The new-tab button
 * asks the server for a fresh code each time it is pressed (services/launchCode.ts).
 *
 * Rules this page keeps:
 *   - No cookies and no browser storage shared with the new tab. Browsers isolate
 *     storage inside frames, so the two tabs meet only at the server: this page polls
 *     the status endpoint.
 *   - Polling never leaves the page. The status endpoint answers normally for a
 *     finished session, and a failure shows a small note and keeps the last status.
 *   - "Completed" comes from the durable completion record (WP7 S1), so it holds after the
 *     session is gone and on a relaunch. It says whether the grade reached Canvas, never a score.
 *   - A survey (WP7) gets survey wording, and once completed no button: one response each. Until
 *     then it says plainly that the survey's last-page "I finished" button is what submits it.
 *   - In a test course (docs/decisions/2026-12-test-mode.md) a banner says so and offers
 *     "Start over", which removes this learner's work on the activity so a test can be rerun.
 */
import { useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { api, decodeSessionToken, type LandingStatus } from '../services/api';
import { exchangeLaunchCode, dropCodeFromAddress, newTabQuery } from '../services/launchCode';
import { useSessionStore } from '../store/sessionStore';

const POLL_MS = 8000;

const PHASE_LABEL: Record<number, string> = {
  1: 'check-in', 2: 'activity', 3: 'reflection conversation', 4: 'summary',
};

type Status = LandingStatus;

/** True when this page is inside another page's frame. Comparing the two window
 *  objects is allowed across origins; reading anything from the top window is not. */
function isFramed(): boolean {
  try { return window.self !== window.top; } catch { return true; }
}

export function LandingPage() {
  const { search } = useLocation();
  const [params] = useSearchParams();
  const code = params.get('code');

  if (!code) return <Navigate to="/error?code=NO_TOKEN" replace />;
  // Not in a frame: nothing to land on. Go straight to the activity, keeping the parameters
  // (the code is still unused; /launch exchanges it).
  if (!isFramed()) return <Navigate to={`/launch${search}`} replace />;
  return <FramedLanding code={code} search={search} persona={params.get('persona')} />;
}

function FramedLanding({ code, search, persona }: { code: string; search: string; persona: string | null }) {
  const setSession = useSessionStore(s => s.setSession);
  const [moduleId, setModuleId]       = useState<string | null>(null);
  const [recipe, setRecipe]           = useState<{ moduleTitle?: string; moduleDescription?: string } | null>(null);
  const [status, setStatus]           = useState<Status | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [badToken, setBadToken]       = useState(false);
  const [badCode, setBadCode]         = useState(false);
  const [opened, setOpened]           = useState(false);
  const [openFailed, setOpenFailed]   = useState(false);
  const [restarted, setRestarted]     = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [restarting, setRestarting]   = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Exchange the code once, and hold the token in memory so the API client can send it.
  // Nothing is stored, and the code leaves the address.
  useEffect(() => {
    let cancelled = false;
    exchangeLaunchCode(code)
      .then(token => {
        if (cancelled) return;
        dropCodeFromAddress();
        try {
          const claims = decodeSessionToken(token);
          setSession({ token, sessionId: claims.sessionId, moduleId: claims.moduleId,
            currentPhase: claims.currentPhase ?? 1, persona: persona ?? undefined });
          setModuleId(claims.moduleId);
        } catch { setBadToken(true); }
      })
      .catch(() => { if (!cancelled) setBadCode(true); });
    return () => { cancelled = true; };
  }, [code]);

  useEffect(() => {
    if (!moduleId) return;
    api.recipe.get(moduleId).then(setRecipe).catch(() => setRecipe({}));
  }, [moduleId]);

  // Ask for the status now, every few seconds while the page is visible, and whenever
  // the student returns to this tab. The activity runs in another tab.
  useEffect(() => {
    if (!moduleId) return;
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // One request at a time, scheduled after the last one finishes. Polling stops for
    // good once the session has ended (it cannot come back) or the token is no longer
    // accepted (asking again will not help), and slows down after repeated failures
    // instead of hammering a struggling server. A hidden tab makes no request.
    const schedule = () => {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, failures >= 3 ? POLL_MS * 4 : POLL_MS);
    };
    const refresh = () => {
      if (stopped) return;
      if (document.hidden) { schedule(); return; }
      api.session.status()
        .then(s => {
          if (stopped) return;
          failures = 0; setStatus(s); setStatusFailed(false);
          if (s.status === 'ended') { stopped = true; return; }
          // Completed cannot change back; keep asking only until the grade has gone through.
          if (s.status === 'completed' && s.grade !== 'pending') { stopped = true; return; }
          schedule();
        })
        .catch((e: Error) => {
          if (stopped) return;
          if (/\b401\b/.test(e.message)) { stopped = true; setStatus({ status: 'ended' }); return; }
          failures += 1; setStatusFailed(true); schedule();
        });
    };
    const wake = () => { if (!stopped && !document.hidden) refresh(); };

    refresh();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, [moduleId]);

  // Tell the host page how tall this page is, using the standard LTI message that
  // Canvas listens for. Measure the page's own container, not the document: a
  // document is never shorter than its frame, so the frame could never shrink.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const post = () => window.parent.postMessage(
      { subject: 'lti.frameResize', height: Math.ceil(el.getBoundingClientRect().height) }, '*');
    post();
    const observer = new ResizeObserver(post);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  if (badToken) return <Navigate to="/error?code=INVALID_TOKEN" replace />;
  if (badCode)  return <Navigate to="/error?code=CODE_INVALID" replace />;

  /** Open the activity in a new tab, signed in with a fresh one-time code. The tab is opened
   *  during the click (so pop-up blockers allow it) and sent to its address once the code arrives. */
  async function openActivity() {
    setOpenFailed(false);
    const tab = window.open('', '_blank');
    if (!tab) { setOpenFailed(true); return; }
    try { tab.opener = null; } catch { /* not ours to change: fine */ }
    try {
      const { code: fresh } = await api.session.launchCode();
      tab.location.href = `${window.location.origin}/launch?${newTabQuery(search, fresh)}`;
      setOpened(true);
    } catch {
      tab.close();
      setOpenFailed(true);
    }
  }

  const ended = status?.status === 'ended';
  const completed = status?.status === 'completed';
  const survey = status?.kind === 'survey';
  // Before the first answer (or if the server cannot be reached) the button is offered, as before.
  const showButton = completed ? !!status?.canOpen : !ended;
  const label = survey
    ? (status?.status === 'in_progress' ? 'Continue the survey' : 'Start the survey')
    : completed ? 'Open the activity again'
    : status?.status === 'in_progress' || status?.status === 'saved' ? 'Continue the activity'
    : status?.status === 'not_started' ? 'Start the activity' : 'Open the activity';

  async function startOver() {
    if (!window.confirm('Start over? This removes your work on this activity in CAP'
      + (survey ? ', including your survey completion,' : '') + ' so you can test it again from the beginning. '
      + "Canvas's gradebook keeps the old grade until a new one is sent.")) return;
    setRestarting(true); setRestartError(null);
    try { await api.session.startOver(); setRestarted(true); }
    catch (e: any) { setRestartError(String(e?.message ?? e)); }
    finally { setRestarting(false); }
  }

  if (restarted) return (
    <div ref={rootRef} style={{ padding: '24px 28px 28px', maxWidth: 680, margin: '0 auto', fontFamily: 'system-ui, sans-serif' }}>
      <h2 style={{ marginTop: 0 }}>{recipe?.moduleTitle ?? 'Your activity'}</h2>
      <div role="status" className="notice">
        <strong>Started over.</strong> Open this assignment from Canvas again (or reload the Canvas page) to begin
        from the start. Canvas keeps the old grade until a new one is sent.
      </div>
    </div>
  );

  return (
    <div ref={rootRef} style={{ padding: '24px 28px 28px', maxWidth: 680, margin: '0 auto', fontFamily: 'system-ui, sans-serif' }}>
      {status?.testMode && (
        <div style={{ background: '#fff4e0', border: '1px solid #f0d9a8', borderRadius: 6, padding: '8px 12px', marginBottom: 16, fontSize: 14, color: '#7a4b00' }}>
          <strong>Test course.</strong> For testing only.{' '}
          <button onClick={startOver} disabled={restarting}
            style={{ marginLeft: 6, background: '#fff', color: '#7a4b00', border: '1px solid #e0c58e', borderRadius: 4, padding: '3px 10px', cursor: 'pointer', fontSize: 13 }}>
            {restarting ? 'Starting over…' : 'Start over'}
          </button>
          {restartError && <div style={{ color: '#a33', marginTop: 6 }}>Could not start over: {restartError}</div>}
        </div>
      )}
      <h2 style={{ marginTop: 0 }}>{recipe?.moduleTitle ?? 'Your activity'}</h2>
      {recipe?.moduleDescription && (
        <p style={{ color: '#444', lineHeight: 1.6 }}>{recipe.moduleDescription}</p>
      )}

      {survey ? (
        <>
          {/* Qualtrics reports completion only when the last page's button is pressed
              (docs/qualtrics-survey-setup.md: the "I finished" block). Until completed, say so plainly. */}
          {!completed && (
            <div style={{ background: '#eef4fb', border: '2px solid #2a6db5', borderRadius: 8, padding: '12px 16px', margin: '4px 0 16px', fontSize: 16, lineHeight: 1.5, color: '#163d66' }}>
              <strong>You are not done until you press "I finished"</strong> on the last page of the survey.
              That button submits your answers. Closing the survey tab before you press it does not count.
            </div>
          )}
          <ul style={{ color: '#555', lineHeight: 1.7, paddingLeft: 20 }}>
            <li>The survey opens in a new browser tab.</li>
            <li>You can take it once. After you press "I finished", you can close that tab; this page then shows Completed.</li>
          </ul>
        </>
      ) : (
        <ul style={{ color: '#555', lineHeight: 1.7, paddingLeft: 20 }}>
          <li>The activity opens in a new browser tab, so you have the whole window to work in.</li>
          <li>Your progress is saved as you go. If you stop, open this assignment in Canvas again to pick up where you left off.</li>
          <li>When you have finished, you can close the new tab.</li>
        </ul>
      )}

      <div role="status" aria-live="polite" className={ended ? 'notice warning' : 'notice'}>
        {status === null && 'Checking your progress…'}
        {status?.status === 'not_started' && (survey ? 'Not started.' : 'You have not started yet.')}
        {status?.status === 'in_progress' && (survey
          ? 'You have opened the survey. Finish it in the other tab, and press "I finished" on its last page.'
          : `In progress: you are at the ${PHASE_LABEL[status.phaseReached ?? 1] ?? 'activity'} stage.`)}
        {completed && <>
          <strong>Completed.</strong>
          {status?.grade === 'posted'  && ' Your grade has been sent to Canvas.'}
          {status?.grade === 'pending' && ' Your grade is on its way to Canvas.'}
        </>}
        {status?.status === 'saved' && 'Your progress is saved. You can continue where you left off.'}
        {ended && (survey
          ? 'This session has ended. Open this assignment in Canvas again to take the survey.'
          : 'This session has ended. If you still need to work on the activity, open this assignment in Canvas again to start a new session.')}
        {statusFailed && (
          <div className="muted" style={{ marginTop: 6 }}>Could not check your progress just now. This page will try again.</div>
        )}
      </div>

      {showButton && (
        <>
          <button type="button" className="primary" onClick={openActivity}>
            {label}
          </button>
          {openFailed && (
            <p role="alert" className="notice error" style={{ marginTop: 12 }}>
              The {survey ? 'survey' : 'activity'} could not be opened. Check that your browser allows new tabs
              from this site, then press the button again. If it still fails, reload this Canvas page.
            </p>
          )}
          {opened && !openFailed && (
            <p className="muted" style={{ marginTop: 12 }}>
              The {survey ? 'survey' : 'activity'} should have opened in a new tab. This page updates by itself as you work.
              If nothing opened, check that your browser allows new tabs from this site.
            </p>
          )}
        </>
      )}
    </div>
  );
}
