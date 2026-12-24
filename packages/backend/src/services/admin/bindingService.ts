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
import { recipeDb } from '../../db/recipeDb';
import { logger } from '../eventLogger';
import { EVENTS } from '@cap/shared';
import { linkRef } from '../lti/activityBinding';
import { moduleReady, readyModules } from '../assessment/moduleReadiness';

const bad = (res: Response, status: number, code: string, message: string) =>
  void res.status(status).json({ error: { code, message } });

const actor = (req: Request) => ((req.session as any)?.email as string) ?? 'unknown';

const keyOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 1000 && v.includes('|');

export async function listBindingsHandler(_req: Request, res: Response): Promise<void> {
  const [rows, modules, testCourses] = await Promise.all([
    bindingDb.list(), recipeDb.listActiveModules(), bindingDb.listTestCourses(),
  ]);
  const titles = new Map(modules.map(m => [m.moduleId, m.moduleTitle]));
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
    // Only modules that are ready may be chosen; a module without fixed check-in questions
    // is incomplete (WP8 part A). Titles above still cover every module.
    bindings, activities: await readyModules(modules),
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

  const modules = await recipeDb.listActiveModules();
  if (!modules.some(m => m.moduleId === activityId)) return bad(res, 400, 'UNKNOWN_ACTIVITY', 'That activity does not exist or is not published.');
  if (!(await moduleReady(activityId)))
    return bad(res, 400, 'ACTIVITY_NOT_READY', 'That module has no check-in questions yet, so it cannot be used. An author must add them and publish it.');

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
