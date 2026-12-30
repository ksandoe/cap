/**
 * surveyService.ts — the consent survey launch (work package 7, S3–S5;
 * docs/decisions/2026-12-survey-launch.md).
 *
 *   POST /survey/start     (student session token) → { redirect } to <surveyAddress>?ct=<ticket>
 *   POST /survey/resolve   (Qualtrics, shared secret) → the ticket's learner key
 *   POST /survey/complete  (Qualtrics, shared secret) → record completion, post 1.0
 *   GET  /survey/done      the page Qualtrics sends the student to at the end
 *
 * Rules (each is tested):
 *   - A ticket is 32 random bytes; only its SHA-256 is stored. It lives SURVEY_TICKET_TTL_DAYS.
 *   - The learner key reaches Qualtrics only through resolve, server to server, never in an
 *     address the student can edit.
 *   - One counted response per student (§5a): start refuses a completed learner; resolve answers
 *     already_completed; the first completion wins and any other ticket gets 'duplicate' and
 *     posts nothing; the same ticket asking again gets the same answer and posts nothing new.
 *   - Completion works from the completion record, not the session, so a student may finish
 *     days after the session expired.
 *   - Logs carry a ticket reference (a hash prefix) and a reason, never the ticket or the key.
 */
import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { surveyTicketDb } from '../../db/surveyTicketDb';
import { completionDb } from '../../db/completionDb';
import { moduleConfigDb } from '../../db/moduleConfigDb';
import { sessionDb } from '../../db/sessionDb';
import { surveyAddressProblem } from '../../config/surveyHosts';
import { retryGradePost, recordRef } from '../grade/completionService';
import { logger } from '../eventLogger';
import { EVENTS, PHASES } from '@cap/shared';
import { recordExpiry } from '../../config/retention';

const TICKET_TTL_DAYS = () => parseInt(process.env.SURVEY_TICKET_TTL_DAYS ?? '30', 10);
const RECORD_TTL_DAYS = () => parseInt(process.env.COMPLETION_RECORD_TTL_DAYS ?? '120', 10);
// How long complete waits for the grade post before answering Qualtrics. A post not finished
// in time stays owed and is retried (next launch, or the admin app's "Retry all").
const GRADE_WAIT_MS   = () => parseInt(process.env.SURVEY_GRADE_WAIT_MS ?? '5000', 10);
const MIN_SECRET_LENGTH = 32;

const now = () => new Date().toISOString();
const epoch = () => Math.floor(Date.now() / 1000);
export const hashTicket = (ticket: string) => crypto.createHash('sha256').update(ticket).digest('hex');
const ticketRef = (hash: string) => hash.slice(0, 10);

const refuse = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });

/** Is this module a survey, and where does it send students? */
async function surveyConfig(moduleId: string) {
  const cfg = await moduleConfigDb.getConfig(moduleId);
  return cfg.activityKind === 'survey' ? { address: cfg.surveyAddress } : null;
}

const isCompleted = (record: any) => record?.status === 'completed';

// ── POST /survey/start ───────────────────────────────────────────────────────

export async function startSurvey(req: Request, res: Response): Promise<void> {
  const token = req.session!;
  const learnerKey = token.canvasUuid;
  const refused = (status: number, code: string, message: string) => {
    logger.info(EVENTS.SURVEY_START_REFUSED, { sessionId: token.sessionId, reason: code });
    refuse(res, status, code, message);
  };

  const survey = await surveyConfig(token.moduleId);
  if (!survey) return refused(409, 'NOT_A_SURVEY', 'This activity is not a survey.');
  if (!learnerKey) return refused(409, 'NO_LEARNER', 'Open the survey from Canvas.');

  const session = await sessionDb.getSession(token.sessionId) as any;
  if (!session || session.moduleId !== token.moduleId)
    return refused(409, 'SESSION_ENDED', 'This session has ended. Open the survey from Canvas again.');

  if (isCompleted(await completionDb.get(learnerKey, token.moduleId)))
    return refused(409, 'ALREADY_COMPLETED', 'You have already completed this survey.');

  // Checked again here, not only when it was saved: the allowlist may have changed since.
  if (surveyAddressProblem(survey.address))
    return refused(503, 'SURVEY_NOT_CONFIGURED', 'The survey is not set up correctly. Please tell your instructor.');

  const ticket = crypto.randomBytes(32).toString('base64url');
  const ticketHash = hashTicket(ticket);
  await surveyTicketDb.put({
    ticketHash, learnerKey, activityId: token.moduleId, sessionId: token.sessionId,
    createdAt: now(), ttl: epoch() + TICKET_TTL_DAYS() * 24 * 3600,
  });
  if (session.phaseReached < PHASES.ACTIVITY || !session.surveyStartedAt) {
    await sessionDb.updateSession(token.sessionId, {
      state: 'LEARNING', phaseReached: PHASES.ACTIVITY, surveyStartedAt: now(), lastActivityAt: now(),
    });
  }

  const redirect = new URL(survey.address!.trim());
  redirect.searchParams.set('ct', ticket);
  logger.info(EVENTS.SURVEY_STARTED, { sessionId: token.sessionId, ticketRef: ticketRef(ticketHash) });
  res.json({ redirect: redirect.toString() });
}

// ── Qualtrics' calls: shared secret, best-effort limit on failed attempts ───

const failures = new Map<string, { count: number; since: number }>();
const FAIL_WINDOW_MS = 10 * 60 * 1000;
const FAIL_LIMIT = 20;

/** Testing only: forget the failed-attempt counts. */
export function resetSurveyLimiterForTests(): void { failures.clear(); }

const sameSecret = (a: string, b: string) =>
  crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

/**
 * Qualtrics' Web Service steps send X-CAP-Survey-Secret. No secret configured (or one too short
 * to be safe) → 503; wrong or missing → 401. After FAIL_LIMIT wrong secrets from one address in
 * ten minutes, further wrong ones from that address get 429 until the window passes. The count
 * lives in this function instance's memory, so it slows guessing, nothing more; the secret is the
 * protection. A request with the right secret is never refused by the count: Qualtrics calls from
 * shared servers, so anyone sending wrong secrets from the same address (or, if the address is
 * unknown, from anywhere) could otherwise block real completions, which Qualtrics does not retry.
 */
export function requireSurveySecret(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.SURVEY_SERVICE_SECRET ?? '';
  if (expected.length < MIN_SECRET_LENGTH) {
    logger.error(EVENTS.SURVEY_SERVICE_REFUSED, { path: req.path, reason: 'not_configured' });
    res.status(503).json({ status: 'not_configured' });
    return;
  }
  const given = req.get('X-CAP-Survey-Secret') ?? '';
  if (!given || !sameSecret(given, expected)) {
    const ip = req.ip ?? 'unknown';
    const f = failures.get(ip);
    if (f && Date.now() - f.since > FAIL_WINDOW_MS) failures.delete(ip);
    if ((failures.get(ip)?.count ?? 0) >= FAIL_LIMIT) {
      logger.warn(EVENTS.SURVEY_SERVICE_REFUSED, { path: req.path, reason: 'rate_limited' });
      res.status(429).json({ status: 'rate_limited' });
      return;
    }
    const cur = failures.get(ip) ?? { count: 0, since: Date.now() };
    cur.count += 1; failures.set(ip, cur);
    logger.warn(EVENTS.SURVEY_SERVICE_REFUSED, { path: req.path, reason: 'bad_secret' });
    res.status(401).json({ status: 'unauthorized' });
    return;
  }
  next();
}

/** The live ticket named in the body, or null (missing, malformed, unknown or expired). */
async function ticketFrom(req: Request) {
  const ct = req.body?.ct;
  if (typeof ct !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(ct)) return null;
  const hash = hashTicket(ct);
  const row = await surveyTicketDb.get(hash);
  if (!row || row.ttl <= epoch()) return { hash, row: null };
  return { hash, row };
}

// ── POST /survey/resolve ─────────────────────────────────────────────────────

export async function resolveSurvey(req: Request, res: Response): Promise<void> {
  const t = await ticketFrom(req);
  if (!t?.row) {
    logger.info(EVENTS.SURVEY_RESOLVED, { ticketRef: t ? ticketRef(t.hash) : null, outcome: 'invalid' });
    res.status(404).json({ status: 'invalid' });
    return;
  }
  const done = isCompleted(await completionDb.get(t.row.learnerKey, t.row.activityId));
  logger.info(EVENTS.SURVEY_RESOLVED, { ticketRef: ticketRef(t.hash), outcome: done ? 'already_completed' : 'ok' });
  if (done) { res.json({ status: 'already_completed' }); return; }
  res.json({ status: 'ok', learnerKey: t.row.learnerKey });
}

// ── POST /survey/complete ────────────────────────────────────────────────────

async function waitAtMost(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([work, new Promise<void>(r => { timer = setTimeout(r, ms); })]); }
  finally { if (timer) clearTimeout(timer); }
}

export async function completeSurvey(req: Request, res: Response): Promise<void> {
  const t = await ticketFrom(req);
  if (!t?.row) {
    logger.info(EVENTS.SURVEY_COMPLETED, { ticketRef: t ? ticketRef(t.hash) : null, outcome: 'invalid' });
    res.status(404).json({ status: 'invalid' });
    return;
  }
  const { learnerKey, activityId } = t.row;
  // Only the call whose conditional write succeeds is 'won'; it alone posts the grade.
  const claim = await completionDb.claimSurveyCompletion(
    learnerKey, activityId, t.hash, now(), recordExpiry(RECORD_TTL_DAYS())!);

  if (claim === 'won') {
    // Grade 1.0 from the completion record (the session may be long gone).
    const record = await completionDb.get(learnerKey, activityId) as any;
    if (record?.posting?.lineItemUrl && record?.posting?.ltiSub) {
      await completionDb.update(learnerKey, activityId, { gradeState: 'pending', gradePostAttempts: record.gradePostAttempts ?? 0 });
      await waitAtMost(retryGradePost({ ...record, gradeState: 'pending', gradePostAttempts: record.gradePostAttempts ?? 0 })
        .catch(err => logger.error(EVENTS.COMPLETION_RECORD_FAILED, { what: 'survey-grade', error: String(err) })),
        GRADE_WAIT_MS());
    } else {
      // No grade line on this launch (or the record was never written at launch): nothing to post.
      const { ltiSub: _s, lineItemUrl: _u, ...rest } = record?.posting ?? {};
      await completionDb.update(learnerKey, activityId, { gradeState: 'none', posting: rest });
    }
  }
  logger.info(EVENTS.SURVEY_COMPLETED, {
    ticketRef: ticketRef(t.hash), recordRef: recordRef(learnerKey, activityId),
    outcome: claim === 'won' ? 'recorded' : claim === 'same' ? 'repeated' : 'duplicate',
  });
  res.json({ status: claim === 'other' ? 'duplicate' : 'recorded' });
}

// ── GET /survey/done ─────────────────────────────────────────────────────────

const DONE_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Survey finished</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin: 48px auto; color: #222; max-width: 560px; padding: 0 24px; }
  h1 { font-size: 22px; color: #1e6b34; }
  p { line-height: 1.6; }
</style></head><body>
<h1>You're done</h1>
<p>Thank you. You can close this tab and return to Canvas.</p>
<script>try { window.close(); } catch (e) {}</script>
</body></html>`;

/** Reads nothing and records nothing. */
export function surveyDone(_req: Request, res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(DONE_PAGE);
}
