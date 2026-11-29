/**
 * testActivityService.ts — The four buttons of the lifecycle test activity
 * (docs/lifecycle-test-activity.md).
 *
 * The test activity stands in for the real one so the launch, the landing page, the new tab
 * and grade return can be tried in minutes. Safety rules, each tested:
 *   - It works only where TEST_ACTIVITY=on (the router refuses otherwise).
 *   - It works only on a session of the test module. A real activity's session gets a 403, so
 *     these buttons can never mark real work complete.
 *   - The session is the one in the signed token, never one named in the address.
 *   - Passing and failing run the real completion tail (grade post, session removal) but write
 *     NO research record and issue NO badge.
 *   - Reset removes CAP's session only. It does not touch Canvas's gradebook.
 */
import { EVENTS, PHASES, TEST_LIFECYCLE_MODULE_ID, type TestActivityAction } from '@cap/shared';
import { sessionDb }     from '../../db/sessionDb';
import { logger }        from '../eventLogger';
import { finishSession } from '../orchestrator/orchestratorService';
import { CANVAS_MODE }   from '../../config/env';

export class TestActivityError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export interface TestActionResult {
  ok: true;
  action: TestActivityAction;
  /** pass and fail only: the score that was sent (1.0 or 0.0). */
  score?: number;
  /** pass and fail only: whether the grade post succeeded. Detail is in the log. */
  gradePosted?: boolean;
  /** pass and fail only: true when CANVAS_MODE=stub, so the grade was only logged, not sent. */
  simulated?: boolean;
}

const now = () => new Date().toISOString();

export async function performTestAction(
  token: { sessionId: string; moduleId: string }, action: TestActivityAction,
): Promise<TestActionResult> {
  // The token is signed, so its module is trustworthy even when the session is gone.
  if (token.moduleId !== TEST_LIFECYCLE_MODULE_ID)
    throw new TestActivityError(403, 'NOT_TEST_ACTIVITY', 'These buttons work only on the lifecycle test activity.');

  const session = await sessionDb.getSession(token.sessionId) as any;
  if (session && session.moduleId !== TEST_LIFECYCLE_MODULE_ID)
    throw new TestActivityError(403, 'NOT_TEST_ACTIVITY', 'These buttons work only on the lifecycle test activity.');

  logger.info(EVENTS.TEST_ACTIVITY_ACTION, { sessionId: token.sessionId, action });

  if (action === 'reset') {
    // Nothing to remove is fine: the session may already be finished.
    if (session) await sessionDb.deleteSession(session.sessionId);
    return { ok: true, action };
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

  // pass | fail: the real completion tail, minus research and badge.
  const passed = action === 'pass';
  // (No ASSESSMENT_COMPLETE event: that one feeds the research analytics, and a test is not an attempt.)
  await sessionDb.updateSession(session.sessionId, { state: 'COMPLETED', completedAt: now() });
  const { score, gradePosted } = await finishSession(session, passed, { badge: false });
  return { ok: true, action, score, gradePosted, simulated: CANVAS_MODE === 'stub' };
}
