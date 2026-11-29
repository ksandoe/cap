/**
 * testActivity.ts — The lifecycle test activity (docs/lifecycle-test-activity.md).
 *
 * A placeholder activity for testing the Canvas launch, the landing page in the frame, the
 * new tab and grade return without doing the simulator. It exists only on a server that has
 * TEST_ACTIVITY=on, and its actions work only on sessions of this one module.
 */
export const TEST_LIFECYCLE_MODULE_ID = 'lifecycle-test';

/** The four things the tester can choose on the placeholder page. */
export const TEST_ACTIVITY_ACTIONS = ['pass', 'fail', 'in-progress', 'reset'] as const;
export type TestActivityAction = typeof TEST_ACTIVITY_ACTIONS[number];
