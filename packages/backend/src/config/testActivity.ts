/**
 * testActivity.ts — The switch for the lifecycle test activity (docs/lifecycle-test-activity.md).
 *
 * OFF unless TEST_ACTIVITY is exactly "on". Read when asked, not at load, so a test can flip it.
 * When off, the test module cannot be launched and its routes refuse every request, so a
 * deployment that never sets it has no way to mark anything complete from a button.
 */
export function isTestActivityEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.TEST_ACTIVITY?.trim().toLowerCase() === 'on';
}
