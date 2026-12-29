/**
 * LaunchPage.tsx
 *
 * Receives a one-time code and the initial phase from the LTI redirect URL (or from the landing
 * page's new-tab button). Exchanges the code once for the session token (services/launchCode.ts,
 * work package 6 A3), takes the code out of the address, decodes the token for session context,
 * stores it in memory (Zustand), and navigates to the wizard.
 *
 * URL shape: /launch?code=<one-time code>&phase=<1-4>&key=<sessionKey>&persona=<key>
 *
 * &key= is the opaque session key CAP "returns to Canvas" — in production
 * it is written to a grade column invisible to the student, and the
 * platform sends it back on relaunch. In the dev flow the launchpad plays
 * Canvas: this page deposits the key into the launchpad's localStorage
 * slot (cap-canvas-key:{persona}:{moduleId}), which the launchpad reads
 * when building its launch links.
 */
import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useSessionStore } from '../store/sessionStore';
import { api, decodeSessionToken } from '../services/api';
import { exchangeLaunchCode, dropCodeFromAddress } from '../services/launchCode';
import { TEST_LIFECYCLE_MODULE_ID } from '@cap/shared';

export function LaunchPage() {
  const [params]     = useSearchParams();
  const navigate     = useNavigate();
  const setSession   = useSessionStore(s => s.setSession);

  const code  = params.get('code');
  const phase = parseInt(params.get('phase') ?? '1', 10);

  useEffect(() => {
    if (!code) { navigate('/error?code=NO_TOKEN'); return; }
    exchangeLaunchCode(code)
      .then(token => { dropCodeFromAddress(); start(token); })
      .catch(() => navigate('/error?code=CODE_INVALID', { replace: true }));
  }, []);

  function start(token: string) {
    try {
      const claims  = decodeSessionToken(token);
      const key     = params.get('key');
      const persona = params.get('persona');
      // Deposit the resume key where "Canvas" keeps it — the launchpad's
      // localStorage stands in for the hidden grade column.
      if (key && persona) {
        try {
          localStorage.setItem(`cap-canvas-key:${persona}:${claims.moduleId}`, key);
        } catch { /* private browsing — key simply won't persist */ }
      }
      setSession({
        token,
        sessionId:    claims.sessionId,
        moduleId:     claims.moduleId,
        currentPhase: claims.currentPhase ?? phase,
        instructorPreview: params.get('instructor') === '1',
        persona:      persona ?? undefined,
      });
      // The lifecycle test activity has a placeholder page instead of the wizard.
      if (claims.moduleId === TEST_LIFECYCLE_MODULE_ID) { navigate('/test-activity', { replace: true }); return; }
      // A survey hands the student to the survey (WP7) instead of the wizard. Only the server
      // knows an activity's kind, so ask it; if asking fails, the wizard handles the session.
      api.session.status()
        .then(s => navigate(s.kind === 'survey' ? '/survey-start' : '/wizard', { replace: true }))
        .catch(() => navigate('/wizard', { replace: true }));
    } catch {
      navigate('/error?code=INVALID_TOKEN');
    }
  }

  return (
    <div style={{ padding: 48, maxWidth: 520, margin: '0 auto' }}>
      <p>{phase > 1 ? 'Resuming your session…' : 'Launching your activity…'}</p>
    </div>
  );
}
