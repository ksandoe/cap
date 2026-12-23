/**
 * testActivityService.ts — The buttons of the lifecycle test activity
 * (docs/lifecycle-test-activity.md).
 *
 * The test activity stands in for the real one so the launch, the landing page, the new tab
 * and grade return can be tried in minutes. Safety rules, each tested:
 *   - It works only on a token issued in a test course (the router refuses otherwise).
 *   - It works only on a session of the test module. A real activity's session gets a 403, so
 *     these buttons can never mark real work complete.
 *   - The session is the one in the signed token, never one named in the address.
 *   - Passing and failing run the real completion tail (grade post, session removal) but write
 *     NO research record and issue NO badge.
 *   - Reset removes CAP's session and the test activity's completion record (B3). It does not
 *     touch Canvas's gradebook.
 *   - Pass, fail and repost all run finishSession, so they write and update the completion record.
 *
 * Diagnostics: when the grade post fails, the answer carries a redacted description of why
 * (which step, Canvas's HTTP status, the start of its answer), and the session is kept so the
 * same score can be posted again ("repost") after a fix, with no new launch. A successful post
 * ends the session as before. The kept session lives until Reset, a relaunch (which starts a
 * fresh one) or its normal expiry.
 */
import { EVENTS, PHASES, TEST_LIFECYCLE_MODULE_ID, type GradeFailure, type TestActivityAction } from '@cap/shared';
import { sessionDb }     from '../../db/sessionDb';
import { logger }        from '../eventLogger';
import { finishSession } from '../orchestrator/orchestratorService';
import { deleteCompletion } from '../grade/completionService';
import { CANVAS_MODE }   from '../../config/env';

export class TestActivityError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export interface TestActionResult {
  ok: true;
  action: TestActivityAction;
  /** pass, fail and repost only: the score that was sent (1.0 or 0.0). */
  score?: number;
  /** pass, fail and repost only: whether the grade post succeeded. */
  gradePosted?: boolean;
  /** pass, fail and repost only: true when CANVAS_MODE=stub, so the grade was only logged. */
  simulated?: boolean;
  /** pass, fail and repost only: how long the grade post took, in milliseconds. */
  durationMs?: number;
  /** A failed post only: why, redacted. */
  gradeError?: GradeFailure;
  /** A failed post only: the session was kept, so "repost" will try again. */
  canPostAgain?: boolean;
}

const now = () => new Date().toISOString();

const NOT_TEST = () => new TestActivityError(403, 'NOT_TEST_ACTIVITY', 'These buttons work only on the lifecycle test activity.');

async function postGrade(session: any, passed: boolean, action: TestActivityAction): Promise<TestActionResult> {
  const started = Date.now();
  // The real completion tail, minus research and badge, keeping the session if the post fails.
  const { score, gradePosted, gradeError } =
    await finishSession(session, passed, { badge: false, keepOnGradeFailure: true, postOnFail: true });
  return {
    ok: true, action, score, gradePosted, simulated: CANVAS_MODE === 'stub',
    durationMs: Date.now() - started,
    ...(gradeError ? { gradeError, canPostAgain: true } : {}),
  };
}

export async function performTestAction(
  token: { sessionId: string; moduleId: string; canvasUuid?: string }, action: TestActivityAction,
): Promise<TestActionResult> {
  // The token is signed, so its module is trustworthy even when the session is gone.
  if (token.moduleId !== TEST_LIFECYCLE_MODULE_ID) throw NOT_TEST();

  const session = await sessionDb.getSession(token.sessionId) as any;
  if (session && session.moduleId !== TEST_LIFECYCLE_MODULE_ID) throw NOT_TEST();

  logger.info(EVENTS.TEST_ACTIVITY_ACTION, { sessionId: token.sessionId, action });

  if (action === 'reset') {
    // Nothing to remove is fine: the session may already be finished.
    if (session) await sessionDb.deleteSession(session.sessionId);
    // The completion record (task B3) goes too, so the next launch starts from nothing instead
    // of showing "completed" or retrying a grade from an earlier test. Only the TEST activity's
    // record, whatever the token says: this can never delete a real activity's record.
    const learnerKey = session?.canvasUuid ?? token.canvasUuid;
    if (learnerKey) await deleteCompletion(learnerKey, TEST_LIFECYCLE_MODULE_ID);
    return { ok: true, action };
  }

  if (action === 'repost') {
    // Only a session whose last grade post failed is kept (completed, with its score noted).
    if (!session || session.state !== 'COMPLETED' || typeof session.testLastScore !== 'number')
      throw new TestActivityError(409, 'NOTHING_TO_REPOST',
        'There is no failed grade post to repeat. Post again is offered only after a failed post.');
    return postGrade(session, session.testLastScore === 1, action);
  }

  if (!session || session.state === 'COMPLETED')
    throw new TestActivityError(409, 'SESSION_ENDED',
      'This test session has already ended. Launch the activity again from Canvas (or choose Complete reset first).');

  if (action === 'in-progress') {
    // The landing page reads "in progress" from the stage reached.
    await sessionDb.updateSession(session.sessionId, {
      state: 'LEARNING', phaseReached: PHASES.ACTIVITY, lastActivityAt: now(),
    });
    return { ok: true, action };
  }

  // pass | fail
  // (No ASSESSMENT_COMPLETE event: that one feeds the research analytics, and a test is not an attempt.)
  const passed = action === 'pass';
  await sessionDb.updateSession(session.sessionId, {
    state: 'COMPLETED', completedAt: now(), testLastScore: passed ? 1 : 0,
  });
  return postGrade(session, passed, action);
}
