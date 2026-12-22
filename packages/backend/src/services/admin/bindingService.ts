/**
 * bindingService.ts — the admin side of A7: list the Canvas placements CAP has seen, and choose
 * which activity each one opens.
 *
 *   GET  /admin/bindings          → every placement seen at a verified launch, bound or not
 *   POST /admin/bindings          → { platformKey, linkKey, activityId, confirm? } bind or re-bind
 *   POST /admin/bindings/unbind   → { platformKey, linkKey }
 *
 * Instructor role. Only placements already seen can be bound (the row must exist), and only to
 * an active activity that no other assignment in the same course uses. Changing an existing
 * binding to another activity needs confirm: true, because students who started the old
 * activity start the new one afresh. Unbound placements can also be set up from Canvas itself,
 * on the page an unmapped launch shows (services/lti/setupPage.ts).
 */
import { Request, Response } from 'express';
import { bindingDb } from '../../db/bindingDb';
import { recipeDb } from '../../db/recipeDb';
import { logger } from '../eventLogger';
import { EVENTS } from '@cap/shared';
import { linkRef } from '../lti/activityBinding';

const bad = (res: Response, status: number, code: string, message: string) =>
  void res.status(status).json({ error: { code, message } });

const actor = (req: Request) => ((req.session as any)?.email as string) ?? 'unknown';

const keyOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 1000 && v.includes('|');

export async function listBindingsHandler(_req: Request, res: Response): Promise<void> {
  const [rows, modules] = await Promise.all([bindingDb.list(), recipeDb.listActiveModules()]);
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
  res.json({ bindings, activities: modules });
}

export async function bindHandler(req: Request, res: Response): Promise<void> {
  const { platformKey, linkKey, activityId, confirm } = req.body ?? {};
  if (!keyOk(platformKey) || !keyOk(linkKey)) return bad(res, 400, 'BAD_REQUEST', 'Choose a placement from the list.');
  if (typeof activityId !== 'string' || !activityId.trim()) return bad(res, 400, 'BAD_REQUEST', 'Choose an activity.');

  const modules = await recipeDb.listActiveModules();
  if (!modules.some(m => m.moduleId === activityId)) return bad(res, 400, 'UNKNOWN_ACTIVITY', 'That activity does not exist or is not published.');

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
