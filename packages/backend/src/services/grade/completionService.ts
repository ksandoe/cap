/**
 * completionService.ts — The durable completion record (task B3,
 * docs/decisions/2026-11-launch-and-grade-return.md §9).
 *
 * One record per learner × activity in the cap-completions table. It exists
 * because sessions are deleted on completion: without it, a grade post that
 * fails while Canvas is unreachable is lost forever.
 *
 * Lifecycle:
 *   - noteLaunch()        — at every launch/resume: upsert status in_progress
 *                           and refresh the posting fields, then retry any
 *                           owed grade in the background.
 *   - recordCompletion()  — at completion, BEFORE the post is attempted:
 *                           status completed, gradeState pending (or 'none'
 *                           when the launch carried no line item).
 *   - recordGradeOutcome()— after the post: posted, or failed with a short
 *                           reason code and an incremented attempt count, or
 *                           'none' (not_gradable) when Canvas refuses the score
 *                           for good (422, see isNotGradable).
 *   - retryGradePost()    — repost from the stored fields (no session needed);
 *                           used by the next launch and the admin action.
 *
 * Privacy: `posting` holds the raw LTI sub, the line item address, the context id, the LTI 1.1
 * sourced id and the return address — server-side only, and only while a grade is owed. Once
 * nothing is owed (posted or 'none') it is emptied (pre-launch row 17). listPendingGrades()
 * strips it for admin views.
 *
 * The owed score is `gradeScore`, kept apart from `lastResult` (the latest attempt): a retake
 * that posts nothing must not lose a pass that is still owed (pre-launch row 33).
 *
 * Every function swallows and logs its own errors (COMPLETION_RECORD_FAILED):
 * the record must never break a launch or a completion. If the table is
 * missing, behaviour degrades to what it was before B3 — the grade post still
 * runs inside finishSession.
 */
import crypto from 'crypto';
import { completionDb } from '../../db/completionDb';
import { moduleConfigDb } from '../../db/moduleConfigDb';
import { postGradeToCanvas } from './gradeService';
import { describeGradeFailure } from './gradeDiagnostics';
import { logger } from '../eventLogger';
import { EVENTS, type GradeFailure } from '@cap/shared';
import { recordExpiry } from '../../config/retention';

// Records expire on RECORD_EXPIRES_ON (Kent, 2026-12-30; config/retention.ts). This rolling
// timer applies only when no date is set.
const RECORD_TTL_DAYS = parseInt(process.env.COMPLETION_RECORD_TTL_DAYS ?? '120', 10);
const now  = () => new Date().toISOString();

const KEY = (learnerKey: string, activityId: string) => ({ learnerKey, activityId });

/**
 * A short reference for one record, safe for logs and for the admin list. The learner key is
 * the same pseudonym across every activity, so it must not leave the server: this is a hash
 * of the key AND the activity, so it identifies one record, cannot be reversed, and cannot be
 * matched against the same learner's record in another activity.
 */
export function recordRef(learnerKey: string, activityId: string): string {
  return crypto.createHash('sha256').update(`${learnerKey}\u0000${activityId}`).digest('hex').slice(0, 12);
}

// How long a launch waits for an owed grade to be retried. Lambda freezes the function as soon
// as the response is sent, so a retry started and left running ("fire and forget") can stall or
// be dropped. The launch waits for it, but only this long, so a slow Canvas cannot hold it up.
const RETRY_WAIT_MS = parseInt(process.env.GRADE_RETRY_WAIT_MS ?? '3000', 10);

async function waitAtMost(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work, new Promise<void>(resolve => { timer = setTimeout(resolve, ms); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The fields a grade post needs, captured from the session/launch. */
function postingFrom(source: any) {
  return {
    lineItemUrl:      source.agsEndpoint,
    ltiSub:           source.ltiSub,
    ltiContextId:     source.ltiContextId,
    lisResultSourcedId: source.lisResultSourcedId,
    returnUrl:        source.returnUrl,
    lastSessionId:    source.sessionId,
  };
}

async function safe(fn: () => Promise<unknown>, what: string): Promise<void> {
  try { await fn(); }
  catch (err) { logger.error(EVENTS.COMPLETION_RECORD_FAILED, { what, error: String(err) }); }
}

/**
 * Launch/resume hook. Upserts the in-progress record and refreshes the posting
 * fields (a new launch can carry a different line item or return URL), then —
 * in the background — retries a grade the record still owes. Never throws and
 * never blocks the launch on the retry.
 */
export async function noteLaunch(ctx: {
  canvasUuid: string; moduleId: string;
  agsEndpoint?: string; ltiSub?: string; ltiContextId?: string;
  lisResultSourcedId?: string; returnUrl?: string;
  attemptNumber?: number;
}): Promise<void> {
  await safe(async () => {
    const key = KEY(ctx.canvasUuid, ctx.moduleId);
    const existing = await completionDb.get(key.learnerKey, key.activityId) as any;

    const posting = postingFrom(ctx);
    if (existing) {
      const updates: Record<string, unknown> = {
        // Once completed, a record stays completed — a relaunch is a new
        // attempt in progress, but the durable record keeps its verdict.
        status: existing.status === 'completed' ? 'completed' : 'in_progress',
        updatedAt: now(),
        ...(ctx.attemptNumber ? { attemptCount: ctx.attemptNumber } : {}),
      };
      // Refresh the posting fields only while a grade is owed — a posted or
      // 'none' record must not pick the raw sub and line item address back up.
      if (existing.gradeState === 'pending' || existing.gradeState === 'failed')
        updates.posting = { ...(existing.posting ?? {}), ...definedOnly(posting) };
      await completionDb.update(key.learnerKey, key.activityId, updates);
    } else {
      await completionDb.put({
        ...key,
        status: 'in_progress',
        attemptCount: ctx.attemptNumber ?? 1,
        posting,
        createdAt: now(), updatedAt: now(),
        ttl: recordExpiry(RECORD_TTL_DAYS),
      });
    }

    // Retry a grade owed from an earlier completed attempt. The launch WAITS for it, for at
    // most RETRY_WAIT_MS: on Lambda a retry left running after the response is sent can be
    // frozen mid-way or dropped. A retry that is not finished in time stays owed (the record
    // still says pending or failed) and is tried again on the next launch.
    const record = await completionDb.get(key.learnerKey, key.activityId) as any;
    if (record && (record.gradeState === 'pending' || record.gradeState === 'failed')
        && record.posting?.lineItemUrl && record.posting?.ltiSub) {
      await waitAtMost(retryGradePost(record).catch(err =>
        logger.error(EVENTS.COMPLETION_RECORD_FAILED, { what: 'launch-retry', error: String(err) })),
        RETRY_WAIT_MS);
    }
  }, 'noteLaunch');
}

/** Drop undefined fields so a launch without a return URL doesn't erase one. */
function definedOnly(obj: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

/**
 * Data minimization (Kent's review; pre-launch row 17): once a grade is posted — or there was
 * never a grade line to post — nothing in `posting` is needed any more, so the whole of it is
 * removed (raw sub, line item address, context id, sourced id, return address, session id).
 * Anything still pending or failed keeps it, because a retry needs it. A later attempt that
 * owes a grade brings fresh values from its own launch.
 */
export function scrubPosting(_posting?: unknown): Record<string, never> {
  return {};
}

const owes = (record: any) => record?.gradeState === 'pending' || record?.gradeState === 'failed';

/**
 * Canvas answers a score post with 422 when it will never accept that score: the person is not
 * a student in the course (an instructor or TA testing the activity, or an enrolment that has
 * ended). Retrying cannot help, so the record stops owing a grade: gradeState 'none' with
 * gradeLastReason 'not_gradable', and the posting fields are scrubbed as for any 'none'.
 * A 422 from the token step is a different problem (CAP's own credentials) and stays 'failed'.
 */
export function isNotGradable(failure: { step?: string; status?: number }): boolean {
  return failure.status === 422 && failure.step !== 'token';
}

/** The record update for a failed post: failed (retried later) or not gradable (never retried). */
function failureUpdate(failure: { step?: string; status?: number }, attempts: number, posting: any): Record<string, unknown> {
  if (isNotGradable(failure)) {
    return {
      gradeState: 'none', gradePostAttempts: attempts, gradeLastReason: 'not_gradable',
      posting: scrubPosting(posting), updatedAt: now(),
    };
  }
  return {
    gradeState: 'failed', gradePostAttempts: attempts,
    gradeLastReason: `${failure.step}${failure.status ? `:${failure.status}` : ''}`,
    updatedAt: now(),
  };
}

/**
 * Completion hook — call BEFORE the grade post is attempted. Writes the
 * durable record as pending (or 'none' when this launch had no grade line, as
 * on the course-navigation placement). If the post then fails, the record is
 * already there to retry from.
 */
export async function recordCompletion(
  session: any, score: number, badgeAwarded: boolean, willPost = badgeAwarded,
): Promise<void> {
  await safe(async () => {
    const key = KEY(session.canvasUuid, session.moduleId);
    const existing = await completionDb.get(key.learnerKey, key.activityId) as any;

    const updates: Record<string, unknown> = {
      status:        'completed',
      lastResult:    { score, badgeAwarded },
      completedAt:   now(),
      updatedAt:     now(),
      ttl:           recordExpiry(RECORD_TTL_DAYS),
    };
    if (session.agsEndpoint && willPost) {
      Object.assign(updates, {
        gradeState: 'pending', gradeScore: score,
        posting: { ...(existing?.posting ?? {}), ...definedOnly(postingFrom(session)) },
      });
      // A new attempt starts a new grade cycle (pre-launch row 34): the count, posted time and
      // reason from an earlier cycle are cleared. The same session completing again (the test
      // activity's "repost" of a failed post) is the same cycle, so its count carries on.
      const sameAttempt = owes(existing) && existing.posting?.lastSessionId === session.sessionId;
      if (!sameAttempt) Object.assign(updates, { gradePostAttempts: 0, gradePostedAt: null, gradeLastReason: null });
    } else if (owes(existing)) {
      // This attempt posts nothing, but an earlier pass is still owed (its post failed): keep
      // owing it, with its own score and posting fields (pre-launch row 33). Records written
      // before gradeScore existed owe their lastResult score.
      updates.gradeScore = existing.gradeScore ?? existing.lastResult?.score;
    } else {
      // Nothing to post. A completed-but-not-passed attempt with a grade line posts nothing by
      // policy — record WHY so the admin view doesn't read it as a failed post. 'none' is
      // terminal, so the posting fields are emptied at once.
      updates.gradeState = 'none';
      updates.posting = scrubPosting();
      if (session.agsEndpoint) updates.gradeLastReason = 'not_passed';
    }
    if (session.attemptNumber) updates.attemptCount = session.attemptNumber;
    if (!existing) { updates.createdAt = now(); updates.gradePostAttempts = 0; }

    if (existing) await completionDb.update(key.learnerKey, key.activityId, updates);
    else          await completionDb.put({ ...key, ...updates });
  }, 'recordCompletion');
}

/**
 * Post-attempt hook — call AFTER postGradeToCanvas settles. Success marks the
 * record posted; failure marks it failed with a short reason code and bumps
 * the attempt count. The record stays retryable either way.
 */
export async function recordGradeOutcome(session: any, gradeError?: GradeFailure): Promise<void> {
  await safe(async () => {
    const key = KEY(session.canvasUuid, session.moduleId);
    const existing = await completionDb.get(key.learnerKey, key.activityId) as any;
    if (!existing) return;   // recordCompletion failed earlier — nothing to update
    if (existing.gradeState === 'none') return;   // no grade line — the post result is meaningless

    const attempts = (existing.gradePostAttempts ?? 0) + 1;
    if (gradeError) {
      await completionDb.update(key.learnerKey, key.activityId, failureUpdate(gradeError, attempts, existing.posting));
    } else {
      await completionDb.update(key.learnerKey, key.activityId, {
        gradeState:        'posted',
        gradePostAttempts: attempts,
        gradePostedAt:     now(),
        gradeLastReason:   null,   // cleared on success
        posting:           scrubPosting(existing.posting),
        updatedAt:         now(),
      });
    }
  }, 'recordGradeOutcome');
}

/**
 * Repost a grade from the completion record — no session required. Used by the
 * next-launch retry and the admin action. AGS overwrites a score for the same
 * user and line item, so a retry cannot create a second score; callers only
 * invoke this while gradeState is pending or failed.
 */
export async function retryGradePost(record: any): Promise<{ posted: boolean; reason?: string }> {
  const key = KEY(record.learnerKey, record.activityId);
  const attempts = (record.gradePostAttempts ?? 0) + 1;

  // postGradeToCanvas only reads sessionId (logs), agsEndpoint and ltiSub. The stand-in id
  // uses the record reference, never the learner key, because it is written to the logs.
  const pseudoSession = {
    sessionId:  record.posting?.lastSessionId ?? `completion:${recordRef(record.learnerKey, record.activityId)}`,
    agsEndpoint: record.posting?.lineItemUrl,
    ltiSub:      record.posting?.ltiSub,
  };
  // The owed score; records written before gradeScore existed owe their lastResult score.
  const score = record.gradeScore ?? record.lastResult?.score ?? 0;

  try {
    await postGradeToCanvas(pseudoSession, score);
    await safe(() => completionDb.update(key.learnerKey, key.activityId, {
      gradeState: 'posted', gradePostAttempts: attempts, gradePostedAt: now(),
      gradeLastReason: null, posting: scrubPosting(record.posting), updatedAt: now(),
    }), 'retry-mark-posted');
    logger.info(EVENTS.GRADE_RETRY, { recordRef: recordRef(record.learnerKey, record.activityId), activityId: record.activityId, posted: true });
    return { posted: true };
  } catch (err) {
    const failure = describeGradeFailure(err);
    const notGradable = isNotGradable(failure);
    await safe(() => completionDb.update(key.learnerKey, key.activityId,
      failureUpdate(failure, attempts, record.posting)), 'retry-mark-failed');
    logger.warn(EVENTS.GRADE_RETRY, {
      recordRef: recordRef(record.learnerKey, record.activityId), activityId: record.activityId, posted: false,
      reason: notGradable ? 'not_gradable' : `${failure.step}${failure.status ? `:${failure.status}` : ''}`,
    });
    return { posted: false, reason: notGradable ? 'not_gradable' : failure.step };
  }
}

/**
 * Admin view: pending/failed records WITHOUT the posting fields and WITHOUT the learner key
 * (both server-side only). `recordRef` identifies a record in the list and in the logs.
 */
export async function listPendingGrades(): Promise<Record<string, unknown>[]> {
  const records = await completionDb.listNeedingGrade() as any[];
  return records.map(({ posting: _p, learnerKey, ...rest }) =>
    ({ recordRef: recordRef(learnerKey, rest.activityId), ...rest }));
}

/**
 * Remove one record. Used only by the lifecycle test activity's reset, so a test can start
 * from nothing; real records are never deleted by any route.
 */
export async function deleteCompletion(
  learnerKey: string, activityId: string, opts: { startOver?: boolean } = {},
): Promise<void> {
  // A survey's record is never deleted: deleting it would reopen the survey to a retake and
  // break "one counted response per student" (WP7 §5a). The only exception is a tester's
  // "Start over" in a test course (startOverService.ts, which checks the course first).
  if (!opts.startOver && (await moduleConfigDb.getConfig(activityId)).activityKind === 'survey') {
    logger.warn(EVENTS.COMPLETION_DELETE_REFUSED, { recordRef: recordRef(learnerKey, activityId), reason: 'survey' });
    return;
  }
  await safe(() => completionDb.delete(learnerKey, activityId), 'deleteCompletion');
}

/** Admin action: retry every owed grade, sequentially. Returns counts. */
export async function retryAllPendingGrades(): Promise<{ retried: number; posted: number; failed: number }> {
  const records = await completionDb.listNeedingGrade() as any[];
  let posted = 0, failed = 0;
  for (const r of records) {
    if (!r.posting?.lineItemUrl || !r.posting?.ltiSub) { failed++; continue; }
    const out = await retryGradePost(r);
    out.posted ? posted++ : failed++;
  }
  return { retried: records.length, posted, failed };
}
