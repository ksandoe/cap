/**
 * SurveyStartPage.tsx — a survey activity's new tab (work package 7, S3).
 *
 * Asks the server for a one-time survey ticket and goes on to the survey with it. The page
 * never sees the learner key: Qualtrics gets it from CAP server to server. The session token
 * stays in memory (LaunchPage put it there) and is sent only to CAP.
 */
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../services/api';
import { useSessionStore } from '../store/sessionStore';

const MESSAGES: Record<string, string> = {
  ALREADY_COMPLETED: 'You have already completed this survey. You can close this tab.',
  SESSION_ENDED:     'This session has ended. Open the survey from Canvas again.',
  NOT_A_SURVEY:      'This activity is not a survey. Open it from Canvas again.',
  SURVEY_NOT_CONFIGURED: 'The survey is not set up correctly yet. Please tell your instructor.',
};

export function SurveyStartPage() {
  const token = useSessionStore(s => s.token);
  const [problem, setProblem] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;   // one ticket per visit, even in React's development double-run
    started.current = true;
    if (!token) { setProblem('Open the survey from Canvas.'); return; }
    api.survey.start()
      .then(r => window.location.replace(r.redirect))
      .catch((e: unknown) => {
        const code = e instanceof ApiError ? e.code : undefined;
        setProblem((code && MESSAGES[code]) ?? 'The survey could not be started. Open it from Canvas again, and tell your instructor if this keeps happening.');
      });
  }, [token]);

  return (
    <div style={{ padding: 48, maxWidth: 560, margin: '0 auto', fontFamily: 'system-ui, sans-serif' }}>
      {problem
        ? <div role="alert" className="notice warning">{problem}</div>
        : <p>Opening the survey…</p>}
    </div>
  );
}
