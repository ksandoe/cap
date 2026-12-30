/**
 * retention.ts — when student records expire (docs/readiness/readiness-summary.md §4).
 *
 * Kent (2026-12-30): student records are kept until a fixed date, set per term, and then
 * deleted. RECORD_EXPIRES_ON is that date (YYYY-MM-DD; the records expire at the end of that
 * day, UTC). For the Spring 2027 pilot it is 2027-12-31. It applies to:
 *   - completion records (cap-completions), including survey completions;
 *   - simulation state (cap-sim-state);
 *   - evaluation records (cap-evaluations), which had no expiry before.
 * In-progress activity sessions and launch-safety rows keep their own short timers.
 *
 * DynamoDB deletes an item some time after its `ttl` (usually within two days), so a record
 * written on the date itself may outlive it by that much.
 *
 * When RECORD_EXPIRES_ON is unset, invalid or already past, the old rolling timers apply
 * (COMPLETION_RECORD_TTL_DAYS, SIM_STATE_TTL_DAYS; evaluation records then get no expiry).
 * A past date must never be written as a `ttl`: DynamoDB would delete a student's completion
 * record, and the grade owed with it, almost at once. A deployed student function logs
 * RECORD_EXPIRY_NOT_SET, RECORD_EXPIRY_INVALID or RECORD_EXPIRY_PAST at every start
 * (studentRoutes.ts), so a forgotten or stale date shows in the logs.
 */

export type RecordExpiryState =
  | { state: 'set'; epoch: number; date: string }
  | { state: 'unset' }
  | { state: 'invalid' }
  | { state: 'past'; date: string };

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** What RECORD_EXPIRES_ON says, read at call time so a test can change it. */
export function recordExpiryState(
  env: NodeJS.ProcessEnv = process.env, nowMs: number = Date.now(),
): RecordExpiryState {
  const raw = (env.RECORD_EXPIRES_ON ?? '').trim();
  if (!raw) return { state: 'unset' };
  const m = DATE.exec(raw);
  if (!m) return { state: 'invalid' };
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const endOfDay = Date.UTC(y, mo - 1, d, 23, 59, 59);
  const check = new Date(endOfDay);
  // Rejects dates that roll over, such as 2027-02-30.
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return { state: 'invalid' };
  }
  if (endOfDay <= nowMs) return { state: 'past', date: raw };
  return { state: 'set', epoch: Math.floor(endOfDay / 1000), date: raw };
}

/**
 * The `ttl` (epoch seconds) for a student record written now: the fixed date when one is set,
 * otherwise `fallbackDays` from now, or no expiry when `fallbackDays` is null.
 */
export function recordExpiry(
  fallbackDays: number | null,
  env: NodeJS.ProcessEnv = process.env, nowMs: number = Date.now(),
): number | undefined {
  const s = recordExpiryState(env, nowMs);
  if (s.state === 'set') return s.epoch;
  if (fallbackDays === null) return undefined;
  return Math.floor(nowMs / 1000) + fallbackDays * 24 * 3600;
}
