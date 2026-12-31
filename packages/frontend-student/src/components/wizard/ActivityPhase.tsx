/**
 * ActivityPhase.tsx — Phase 2: the learning activity, one wizard screen
 * per module step.
 *
 * Each step renders its content blocks in order (see blocks.tsx):
 *   rich text (sanitized HTML), guided tool (instructions with per-student
 *   {param} substitution, lightweight branches, progress bar, app frame),
 *   knowledge check (formative, unrecorded), checklist (self-verification).
 *
 * On the final step, "I have completed the activity" → confirmation →
 * POST verify-sap → poll verify-status every 3s → advance on SAP_VERIFIED.
 *
 * A real-SAP activity (a guided tool with tool 'sap_webgui') frames the SAP WebGUI once,
 * beside every step, so the student stays signed in and on the same screen while moving
 * between steps. A step with checkpoint questions opens the next step only once they are
 * answered correctly (docs/decisions/2027-01-sap-webgui-activities.md).
 *
 * TODO (Phase 2): gate enforcement per step, persisted completion state.
 */
import { useEffect, useRef, useState } from 'react';
import { checkpointBlocks, usesWebgui } from '@cap/shared';
import { api } from '../../services/api';
import { useSessionStore } from '../../store/sessionStore';
import { BlockView, WebGuiFrame, postProgress } from './blocks';

const POLL_INTERVAL_MS = 3_000;
const POLL_TIMEOUT_MS  = 60_000; // client-side ceiling; SAP query itself times out server-side

export function ActivityPhase() {
  const sessionId    = useSessionStore(s => s.sessionId);
  const recipe       = useSessionStore(s => s.recipe);
  const activityStep = useSessionStore(s => s.activityStep);
  const setStep      = useSessionStore(s => s.setActivityStep);
  const setPhase     = useSessionStore(s => s.setPhase);
  const checkpoints  = useSessionStore(s => s.checkpoints);
  const webguiUrl    = useSessionStore(s => s.webguiUrl);

  const [confirming, setConfirming] = useState(false);
  const [verifying,  setVerifying]  = useState(false);
  const [error,      setError]      = useState<string | null>(null);
  // Student-safe per-document findings from a failed check (sim activities).
  const [verifyItems, setVerifyItems] = useState<
    { status: 'ok' | 'missing' | 'mismatch'; studentMessage: string }[]
  >([]);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const steps = recipe?.steps ?? [];
  const step  = steps[activityStep];
  const isLast = activityStep === steps.length - 1;
  const webgui = usesWebgui(recipe);
  // This step's checkpoints not yet answered correctly: they hold the student on this step.
  const unanswered = step ? checkpointBlocks({ steps: [step] }).filter(b => !checkpoints[b.blockId]?.correct) : [];
  const held = unanswered.length > 0;

  function goTo(i: number) {
    setStep(i);
    postProgress(i);
  }

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  async function startVerification() {
    if (!sessionId || verifying) return;
    setConfirming(false);
    setVerifying(true);
    setError(null);
    setVerifyItems([]);
    try {
      await api.session.verifySap(sessionId);
    } catch (e: any) {
      setError('Verification could not be started. Please try again in a moment.');
      setVerifying(false);
      return;
    }

    const started = Date.now();
    pollRef.current = setInterval(async () => {
      try {
        const { status, sapVerificationError } = await api.session.verifyStatus(sessionId!);
        if (status === 'SAP_VERIFIED') {
          stopPolling();
          setPhase(3);
        } else if ((status === 'LEARNING' || status === 'ACTIVITY') && sapVerificationError) {
          stopPolling();
          // Sim activities return student-safe per-document findings; live
          // SAP only reports which types weren't found.
          const items = (sapVerificationError.items ?? []) as {
            status: 'ok' | 'missing' | 'mismatch'; studentMessage: string;
          }[];
          if (items.length) {
            setVerifyItems(items);
          } else {
            const missing = sapVerificationError.missingTypes?.length
              ? `The following items weren't found yet: ${sapVerificationError.missingTypes.join(', ')}. ` +
                'Complete them and try again.'
              : 'The system that checks your work is temporarily unavailable. Please try again in a few minutes.';
            setError(missing);
          }
        } else if (Date.now() - started > POLL_TIMEOUT_MS) {
          stopPolling();
          setError('Verification is taking longer than expected. Please try again.');
        }
      } catch {
        stopPolling();
        setError('Lost connection while verifying. Please try again.');
      }
    }, POLL_INTERVAL_MS);
  }

  function stopPolling() {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = null;
    setVerifying(false);
  }

  if (!step) {
    return <p className="muted">This module has no activity steps yet.</p>;
  }

  const content = (
    <div>
      <h2>{step.title}</h2>
      {step.description && <p className="muted" style={{ marginTop: 0 }}>{step.description}</p>}

      {step.blocks.map(b => <BlockView key={b.blockId} block={b} />)}

      {error && <div className="notice error" role="alert">{error}</div>}

      {verifyItems.length > 0 && (
        <div className="notice error" role="alert">
          <p style={{ marginTop: 0, fontWeight: 600 }}>
            Check your work — these need another look:
          </p>
          <ul className="verify-items">
            {verifyItems.map((it, i) => (
              <li key={i} className={it.status === 'ok' ? 'ok' : ''}>
                {it.status === 'ok' ? '✓ ' : ''}{it.studentMessage}
              </li>
            ))}
          </ul>
        </div>
      )}

      {confirming && (
        <div className="notice">
          <p>Have you finished all of the steps in this module?</p>
          <button className="primary" onClick={startVerification}>Yes, check my work</button>
          <button className="secondary" onClick={() => setConfirming(false)}>Not yet</button>
        </div>
      )}

      {verifying && (
        <p className="muted" role="status">Checking your work — this usually takes a few seconds…</p>
      )}

      {held && !verifying && (
        <p className="muted" style={{ marginBottom: 0 }}>
          Answer the {unanswered.length === 1 ? 'checkpoint question' : 'checkpoint questions'} on this step to continue.
        </p>
      )}

      <div className="step-nav">
        <button className="secondary" disabled={activityStep === 0}
          onClick={() => goTo(activityStep - 1)}>
          ← Back
        </button>
        {!isLast && (
          <button className="primary" disabled={held} onClick={() => goTo(activityStep + 1)}>
            Next: {steps[activityStep + 1].title} →
          </button>
        )}
        {isLast && !confirming && !verifying && (
          <button className="primary" disabled={held} onClick={() => setConfirming(true)}>
            I have completed the activity
          </button>
        )}
      </div>
    </div>
  );

  if (!webgui) return content;
  // The frame sits outside the step's content, at the same place in the tree on every step,
  // so React keeps the same iframe (and the student's SAP sign-in) when the step changes.
  return (
    <div className="webgui-layout">
      <div>{content}</div>
      <div className="webgui-pane"><WebGuiFrame url={webguiUrl} /></div>
    </div>
  );
}
