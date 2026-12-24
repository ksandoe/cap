/**
 * CheckinPhase.tsx — Phase 1: check-in survey.
 *
 * Fetches the module's fixed questions (written during authoring; since WP8 part A a
 * student never causes them to be generated), renders them by response type
 * (Likert / multiple choice / short text), and submits all responses
 * before advancing to Phase 2. Responses are not graded.
 */
import { useEffect, useState } from 'react';
import { api, CheckinQuestion } from '../../services/api';
import { useSessionStore } from '../../store/sessionStore';
import { CheckinResponse, normalizeCheckinOptions } from '@cap/shared';

export function CheckinPhase() {
  const sessionId     = useSessionStore(s => s.sessionId);
  const setPhase      = useSessionStore(s => s.setPhase);
  const setResponses  = useSessionStore(s => s.setCheckinResponses);

  const [questions, setQuestions] = useState<CheckinQuestion[] | null>(null);
  const [answers,   setAnswers]   = useState<Record<string, string>>({});
  const [error,     setError]     = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    api.assessment.checkinQuestions()
      // The backend normalizes options too, but stay defensive — the LLM
      // has emitted objects and number arrays here (white-screen crashes).
      .then(r => setQuestions(r.questions.map(q => ({
        ...q, options: normalizeCheckinOptions(q.options),
      }))))
      .catch(e => setError(e?.status === 409
        // The module has no check-in questions (it cannot normally be started then).
        ? "This activity isn't ready yet: its check-in questions haven't been written. Please check back later, or let your instructor know."
        : `Could not load the check-in questions. ${e.message}`));
  }, []);

  const allAnswered = !!questions && questions.every(q => (answers[q.questionKey] ?? '').trim() !== '');

  async function submit() {
    if (!allAnswered || !sessionId || submitting) return;
    setSubmitting(true);
    const responses: CheckinResponse[] = questions!.map(q => ({
      questionKey:  q.questionKey,
      questionText: q.questionText,
      responseType: q.responseType,
      theme:        q.theme,
      response:     answers[q.questionKey],
    }));
    try {
      await api.session.submitCheckin(sessionId, responses);
      setResponses(responses);
      setPhase(2);
    } catch (e: any) {
      setError(`Could not save your answers. ${e.message}`);
      setSubmitting(false);
    }
  }

  if (error) {
    return <div className="notice error" role="alert">{error}</div>;
  }
  if (!questions) {
    return <p className="muted">Preparing a few questions about your background…</p>;
  }

  return (
    <div>
      <h2>Before you start</h2>
      <p className="muted">
        A few quick questions about your experience. These aren’t graded — they
        help tailor the conversation you’ll have after the activity.
      </p>

      {questions.map((q, qi) => (
        <fieldset key={q.questionKey} className="question">
          <legend>{qi + 1}. {q.questionText}</legend>

          {q.responseType === 'short_text' ? (
            <input
              type="text"
              maxLength={150}
              value={answers[q.questionKey] ?? ''}
              onChange={e => setAnswers(a => ({ ...a, [q.questionKey]: e.target.value }))}
              aria-label={q.questionText}
            />
          ) : (
            <div className="options">
              {(q.options ?? []).map(opt => (
                <label key={opt} className="option">
                  <input
                    type="radio"
                    name={q.questionKey}
                    value={opt}
                    checked={answers[q.questionKey] === opt}
                    onChange={() => setAnswers(a => ({ ...a, [q.questionKey]: opt }))}
                  />
                  {opt}
                </label>
              ))}
            </div>
          )}
        </fieldset>
      ))}

      <button className="primary" disabled={!allAnswered || submitting} onClick={submit}>
        {submitting ? 'Saving…' : 'Continue to the activity'}
      </button>
    </div>
  );
}
