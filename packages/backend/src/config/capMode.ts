/**
 * capMode.ts — test or production behaviour (docs/decisions/2026-12-test-mode.md).
 *
 * CAP_MODE=test makes every course on this server a TEST COURSE. Anything else, unset included,
 * is production: only courses an admin has marked as test courses (admin app, Canvas
 * assignments) get test behaviour. Test behaviour is:
 *   - anyone who launches an unmapped assignment may choose its activity (production: Canvas
 *     instructors, TAs, designers and administrators only);
 *   - the lifecycle test activity is offered and works;
 *   - a tester can start an activity over, survey included.
 * Read when asked, not at load, so a test can flip it.
 */
export type CapMode = 'test' | 'production';

export function serverMode(env: NodeJS.ProcessEnv = process.env): CapMode {
  return env.CAP_MODE?.trim().toLowerCase() === 'test' ? 'test' : 'production';
}

/** A value that is set but is neither "test" nor "production": treated as production, and logged. */
export function capModeUnrecognised(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.CAP_MODE?.trim().toLowerCase();
  return !!v && v !== 'test' && v !== 'production';
}
