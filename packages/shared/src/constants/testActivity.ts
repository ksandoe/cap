/**
 * testActivity.ts — The lifecycle test activity (docs/lifecycle-test-activity.md).
 *
 * A placeholder activity for testing the Canvas launch, the landing page in the frame, the
 * new tab and grade return without doing the simulator. It exists only on a server that has
 * TEST_ACTIVITY=on, and its actions work only on sessions of this one module.
 */
export const TEST_LIFECYCLE_MODULE_ID = 'lifecycle-test';

/** What the tester can do on the placeholder page. `repost` is offered only after a failed
 *  grade post: it posts the same score again, so a fix can be tried without a new launch. */
export const TEST_ACTIVITY_ACTIONS = ['pass', 'fail', 'in-progress', 'reset', 'repost'] as const;
export type TestActivityAction = typeof TEST_ACTIVITY_ACTIONS[number];

/**
 * What a failed grade post looks like to the tester. Everything here has been redacted
 * (no token, key, e-mail address or address path) and shortened. Only the lifecycle test
 * route returns it; real completion never does.
 */
export interface GradeFailure {
  /** Which step failed, as named by the grade client, e.g. "token" or "post". "request" and
   *  "unknown" mean the client did not say. */
  step: string;
  /** The HTTP status Canvas answered with, when it answered. */
  status?: number;
  /** A network or client code such as ECONNABORTED. */
  code?: string;
  message: string;
  /** The start of Canvas's answer, redacted. */
  body?: string;
  /** The kid sent in the client-assertion header — a public identifier, shown
   *  on token failures so what was sent is visible (e.g. KidNotFound). */
  kid?: string;
}
