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
 *                           reason code and an incremented attempt count.
 *   - retryGradePost()    — repost from the stored fields (no session needed);
 *                           used by the next launch and the admin action.
 *
 * Privacy: `posting` holds the raw LTI sub and the line item address —
 * server-side only. listPendingGrades() strips it for admin views.
 *
 * Every function swallows and logs its own errors (COMPLETION_RECORD_FAILED):
 * the record must never break a launch or a completion. If the table is
 * missing, behaviour degrades to what it was before B3 — the grade post still
 * runs inside finishSession.
 */
import { completionDb } from '../../db/completionDb';
import { postGradeToCanvas } from './gradeService';
import { describeGradeFailure } from './gradeDiagnostics';
import { logger } from '../eventLogger';
import { EVENTS, type GradeFailure } from '@cap/shared';

// Retention is an open question for David (§9.5); 120 days matches the
// simulator-state retention until he says otherwise.
const RECORD_TTL_DAYS = parseInt(process.env.COMPLETION_RECORD_TTL_DAYS ?? '120', 10);
const ttlIn = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;
const now  = () => new Date().toISOString();

const KEY = (learnerKey: string, activityId: string) => ({ learnerKey, activityId });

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
      await completionDb.update(key.learnerKey, key.activityId, {
        status: 'in_progress',
        posting: { ...(existing.posting ?? {}), ...definedOnly(posting) },
        updatedAt: now(),
        ...(ctx.attemptNumber ? { attemptCount: ctx.attemptNumber } : {}),
      });
    } else {
      await completionDb.put({
        ...key,
        status: 'in_progress',
        attemptCount: ctx.attemptNumber ?? 1,
        posting,
        createdAt: now(), updatedAt: now(),
        ttl: ttlIn(RECORD_TTL_DAYS * 24 * 3600),
      });
    }

    // Retry a grade owed from an earlier completed attempt. Fire-and-forget:
    // the launch must not wait on Canvas.
    const record = await completionDb.get(key.learnerKey, key.activityId) as any;
    if (record && (record.gradeState === 'pending' || record.gradeState === 'failed')
        && record.posting?.lineItemUrl && record.posting?.ltiSub) {
      void retryGradePost(record).catch(err =>
        logger.error(EVENTS.COMPLETION_RECORD_FAILED, { what: 'launch-retry', error: String(err) }));
    }
  }, 'noteLaunch');
}

/** Drop undefined fields so a launch without a return URL doesn't erase one. */
function definedOnly(obj: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

/**
 * Completion hook — call BEFORE the grade post is attempted. Writes the
 * durable record as pending (or 'none' when this launch had no grade line, as
 * on the course-navigation placement). If the post then fails, the record is
 * already there to retry from.
 */
export async function recordCompletion(
  session: any, score: number, badgeAwarded: boolean,
): Promise<void> {
  await safe(async () => {
    const key = KEY(session.canvasUuid, session.moduleId);
    const existing = await completionDb.get(key.learnerKey, key.activityId) as any;

    const updates: Record<string, unknown> = {
      status:        'completed',
      lastResult:    { score, badgeAwarded },
      gradeState:    session.agsEndpoint ? 'pending' : 'none',
      posting:       { ...(existing?.posting ?? {}), ...definedOnly(postingFrom(session)) },
      completedAt:   now(),
      updatedAt:     now(),
      ttl:           ttlIn(RECORD_TTL_DAYS * 24 * 3600),
    };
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
      await completionDb.update(key.learnerKey, key.activityId, {
        gradeState:        'failed',
        gradePostAttempts: attempts,
        gradeLastReason:   `${gradeError.step}${gradeError.status ? `:${gradeError.status}` : ''}`,
        updatedAt:         now(),
      });
    } else {
      await completionDb.update(key.learnerKey, key.activityId, {
        gradeState:        'posted',
        gradePostAttempts: attempts,
        gradePostedAt:     now(),
        gradeLastReason:   null,   // cleared on success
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

  // postGradeToCanvas only reads sessionId (logs), agsEndpoint and ltiSub.
  const pseudoSession = {
    sessionId:  record.posting?.lastSessionId ?? `completion:${record.learnerKey}:${record.activityId}`,
    agsEndpoint: record.posting?.lineItemUrl,
    ltiSub:      record.posting?.ltiSub,
  };
  const score = record.lastResult?.score ?? 0;

  try {
    await postGradeToCanvas(pseudoSession, score);
    await safe(() => completionDb.update(key.learnerKey, key.activityId, {
      gradeState: 'posted', gradePostAttempts: attempts, gradePostedAt: now(),
      gradeLastReason: null, updatedAt: now(),
    }), 'retry-mark-posted');
    logger.info(EVENTS.GRADE_RETRY, { learnerKey: record.learnerKey, activityId: record.activityId, posted: true });
    return { posted: true };
  } catch (err) {
    const failure = describeGradeFailure(err);
    await safe(() => completionDb.update(key.learnerKey, key.activityId, {
      gradeState: 'failed', gradePostAttempts: attempts,
      gradeLastReason: `${failure.step}${failure.status ? `:${failure.status}` : ''}`,
      updatedAt: now(),
    }), 'retry-mark-failed');
    logger.warn(EVENTS.GRADE_RETRY, {
      learnerKey: record.learnerKey, activityId: record.activityId, posted: false,
      reason: `${failure.step}${failure.status ? `:${failure.status}` : ''}`,
    });
    return { posted: false, reason: failure.step };
  }
}

/** Admin view: pending/failed records WITHOUT the posting fields (server-side only). */
export async function listPendingGrades(): Promise<Record<string, unknown>[]> {
  const records = await completionDb.listNeedingGrade() as any[];
  return records.map(({ posting: _p, ...rest }) => rest);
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
