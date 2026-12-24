/**
 * bindingService.ts — the admin side of A7: list the Canvas placements CAP has seen, and choose
 * which activity each one opens.
 *
 *   GET  /admin/bindings          → every placement seen at a verified launch, bound or not
 *   POST /admin/bindings          → { platformKey, linkKey, activityId, confirm? } bind or re-bind
 *   POST /admin/bindings/unbind   → { platformKey, linkKey }
 *   POST /admin/test-courses      → { platformKey, contextPart, on }  (admin role)
 *
 * Instructor role. Only placements already seen can be bound (the row must exist), and only to
 * an active activity that no other assignment in the same course uses. Changing an existing
 * binding to another activity needs confirm: true, because students who started the old
 * activity start the new one afresh. Unbound placements can also be set up from Canvas itself,
 * on the page an unmapped launch shows (services/lti/setupPage.ts).
 */
import { Request, Response } from 'express';
import { createHash } from 'crypto';
import { bindingDb } from '../../db/bindingDb';
import { serverMode } from '../../config/capMode';
import { logger } from '../eventLogger';
import { EVENTS, TEST_LIFECYCLE_MODULE_ID } from '@cap/shared';
import { linkRef } from '../lti/activityBinding';
import { offeredActivities, activityTitles } from '../activity/activityCatalog';

const bad = (res: Response, status: number, code: string, message: string) =>
  void res.status(status).json({ error: { code, message } });

const actor = (req: Request) => ((req.session as any)?.email as string) ?? 'unknown';

const keyOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 1000 && v.includes('|');

export async function listBindingsHandler(_req: Request, res: Response): Promise<void> {
  const [rows, ready, titles, testCourses] = await Promise.all([
    bindingDb.list(), offeredActivities(), activityTitles(), bindingDb.listTestCourses(),
  ]);
  // The lifecycle test activity stays choosable here, as before; it launches only in a test course.
  const testTitle = titles.get(TEST_LIFECYCLE_MODULE_ID);
  const offered = testTitle ? [...ready, { moduleId: TEST_LIFECYCLE_MODULE_ID, moduleTitle: testTitle }] : ready;
  const bindings = rows
    .map(r => ({
      platformKey:       r.platformKey,
      linkKey:           r.linkKey,
      contextTitle:      r.contextTitle ?? null,
      resourceLinkTitle: r.resourceLinkTitle ?? null,
      activityId:        r.activityId ?? null,
      activityTitle:     r.activityId ? titles.get(r.activityId) ?? null : null,
      firstSeenAt:       r.firstSeenAt ?? null,
      lastSeenAt:        r.lastSeenAt ?? null,
      boundAt:           r.boundAt ?? null,
      boundBy:           r.boundBy ?? null,
    }))
    .sort((a, b) => String(b.lastSeenAt ?? '').localeCompare(String(a.lastSeenAt ?? '')));
  res.json({
    // The ready activities made on the Activities page (WP8 part B). Titles above cover every
    // activity an assignment may already be mapped to, legacy modules included.
    bindings, activities: offered,
    // Test mode (docs/decisions/2026-12-test-mode.md): CAP_MODE=test makes every course a test course.
    serverMode: serverMode(),
    testCourses: testCourses.map(t => ({
      platformKey: t.platformKey, contextPart: t.linkKey.slice('#test|'.length),
      setAt: t.setAt ?? null, setBy: t.setBy ?? null,
    })),
  });
}

/** A short, non-reversible reference to a course, for log lines. */
const courseRef = (platformKey: string, contextPart: string) =>
  createHash('sha256').update(`${platformKey}\n${contextPart}`).digest('hex').slice(0, 12);

/** Admin only: mark a course as a test course, or remove the mark. Only courses CAP has seen. */
export async function setTestCourseHandler(req: Request, res: Response): Promise<void> {
  const { platformKey, contextPart, on } = req.body ?? {};
  if (!keyOk(platformKey) || typeof contextPart !== 'string' || !contextPart || contextPart.length > 500
      || contextPart.includes('|') || contextPart.startsWith('#') || typeof on !== 'boolean')
    return bad(res, 400, 'BAD_REQUEST', 'Choose a course from the list.');
  const placements = await bindingDb.listForContext(platformKey, contextPart);
  if (!placements.length) return bad(res, 404, 'NOT_FOUND', 'CAP has not seen a launch from that course yet.');
  await bindingDb.setTestCourse(platformKey, contextPart, on, actor(req), new Date().toISOString(),
    placements.find(p => p.contextTitle)?.contextTitle);
  logger.info(EVENTS.TEST_COURSE_CHANGED, { courseRef: courseRef(platformKey, contextPart), on, by: actor(req) });
  res.json({ ok: true });
}

export async function bindHandler(req: Request, res: Response): Promise<void> {
  const { platformKey, linkKey, activityId, confirm } = req.body ?? {};
  if (!keyOk(platformKey) || !keyOk(linkKey)) return bad(res, 400, 'BAD_REQUEST', 'Choose a placement from the list.');
  if (typeof activityId !== 'string' || !activityId.trim()) return bad(res, 400, 'BAD_REQUEST', 'Choose an activity.');

  // Only a ready activity from the Activities page (WP8 part B), or the lifecycle test activity.
  const offered = await offeredActivities();
  if (activityId !== TEST_LIFECYCLE_MODULE_ID && !offered.some(m => m.moduleId === activityId)) {
    const exists = (await activityTitles()).has(activityId);
    return exists
      ? bad(res, 400, 'ACTIVITY_NOT_READY', 'That activity is not ready (retired, or its module has no check-in questions), so it cannot be chosen.')
      : bad(res, 400, 'UNKNOWN_ACTIVITY', 'That activity does not exist. Add it on the Activities page first.');
  }

  const current = await bindingDb.get(platformKey, linkKey);
  if (!current) return bad(res, 404, 'NOT_FOUND', 'CAP has not seen a launch from that placement yet. Launch it once from Canvas first.');
  if (current.activityId && current.activityId !== activityId && confirm !== true) {
    return bad(res, 409, 'CONFIRM_REBIND',
      `This placement already opens "${current.activityId}". Students who started it will start "${activityId}" afresh. Confirm to change it.`);
  }

  const result = await bindingDb.bind(platformKey, linkKey, activityId, actor(req), new Date().toISOString(),
    { mustExist: true, onlyIfUnbound: false });
  if (result === 'not_found') return bad(res, 404, 'NOT_FOUND', 'That placement no longer exists.');
  if (result === 'taken') return bad(res, 409, 'ACTIVITY_IN_USE', 'Another assignment in this course already opens that activity. Unset it there first.');
  if (result === 'conflict') return bad(res, 409, 'CHANGED', 'Someone changed this assignment meanwhile. Reload and try again.');
  logger.info(EVENTS.ACTIVITY_BINDING_CHANGED, {
    linkRef: linkRef(platformKey, linkKey), from: current.activityId ?? null, to: activityId, by: actor(req),
  });
  res.json({ ok: true });
}

export async function unbindHandler(req: Request, res: Response): Promise<void> {
  const { platformKey, linkKey } = req.body ?? {};
  if (!keyOk(platformKey) || !keyOk(linkKey)) return bad(res, 400, 'BAD_REQUEST', 'Choose a placement from the list.');
  const current = await bindingDb.get(platformKey, linkKey);
  const ok = await bindingDb.unbind(platformKey, linkKey, actor(req), new Date().toISOString());
  if (!ok) return bad(res, 404, 'NOT_FOUND', 'That placement no longer exists.');
  logger.info(EVENTS.ACTIVITY_BINDING_CHANGED, {
    linkRef: linkRef(platformKey, linkKey), from: current?.activityId ?? null, to: null, by: actor(req),
  });
  res.json({ ok: true });
}
