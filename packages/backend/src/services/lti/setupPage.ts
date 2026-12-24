/**
 * setupPage.ts — the page an unmapped Canvas assignment shows on launch: pick the activity it
 * opens (A7, docs/decisions/2026-12-activity-binding.md).
 *
 * The launch is verified first. The page carries a short-lived SETUP TICKET, signed with a key
 * derived from SESSION_JWT_SECRET for this purpose only, naming the placement (platform,
 * deployment, course, assignment) and the titles Canvas sent. POST /lti/setup accepts a ticket
 * and an activity and saves the mapping; the next launch from that assignment goes straight to
 * the activity. The ticket holds Canvas placement identifiers and titles only, never the
 * person's subject or anything about them.
 *
 * Who may choose (docs/decisions/2026-12-test-mode.md): in a test course anyone who launches;
 * elsewhere only Canvas instructors, TAs, designers and administrators (testMode.ts). Everyone
 * else sees "not set up yet" and gets no ticket, so holding a ticket means the launch was allowed.
 * The ticket also records whether the course was a test course, which decides whether the
 * lifecycle test activity is offered.
 */
import { createHmac, randomUUID } from 'crypto';
import { SignJWT, jwtVerify } from 'jose';
import { Request, Response } from 'express';
import { requireSecret } from '../../config/secrets';
import { bindingDb, contextPart, type Titles } from '../../db/bindingDb';
import { recipeDb } from '../../db/recipeDb';
import { logger } from '../eventLogger';
import { EVENTS, TEST_LIFECYCLE_MODULE_ID } from '@cap/shared';
import { linkRef } from './activityBinding';
import { offeredActivities } from '../activity/activityCatalog';

export const SETUP_TTL_SECONDS = 1800;
const AUD = 'cap-lti-setup';

const setupKey = () => createHmac('sha256', requireSecret('SESSION_JWT_SECRET')).update('cap-lti-setup-v1').digest();

export interface SetupTicket { platformKey: string; linkKey: string; titles: Titles; testMode: boolean }

export async function issueSetupTicket(t: SetupTicket): Promise<string> {
  return new SignJWT({ pk: t.platformKey, lk: t.linkKey, ct: t.titles.contextTitle, rt: t.titles.resourceLinkTitle, tm: t.testMode })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('cap').setAudience(AUD).setJti(randomUUID())
    .setIssuedAt().setExpirationTime(`${SETUP_TTL_SECONDS}s`)
    .sign(setupKey());
}

export async function readSetupTicket(token: unknown): Promise<SetupTicket | null> {
  if (typeof token !== 'string' || !token || token.length > 4096) return null;
  try {
    const { payload } = await jwtVerify(token, setupKey(), { issuer: 'cap', audience: AUD, algorithms: ['HS256'] });
    if (typeof payload.pk !== 'string' || typeof payload.lk !== 'string') return null;
    return {
      platformKey: payload.pk, linkKey: payload.lk,
      titles: {
        contextTitle:      typeof payload.ct === 'string' ? payload.ct : undefined,
        resourceLinkTitle: typeof payload.rt === 'string' ? payload.rt : undefined,
      },
      testMode: payload.tm === true,
    };
  } catch { return null; }
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);

const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin: 24px; color: #222; max-width: 640px; }
  h1 { font-size: 20px; color: #1e6b34; }
  p { line-height: 1.5; }
  label { display: block; padding: 8px 10px; border: 1px solid #ddd; border-radius: 6px; margin: 6px 0; cursor: pointer; }
  label.used { color: #888; cursor: not-allowed; background: #f6f6f6; }
  .muted { color: #666; font-size: 13px; }
  .error { color: #a33; }
  button { background: #1e6b34; color: #fff; border: 0; border-radius: 4px; padding: 10px 22px; font-size: 15px; cursor: pointer; margin-top: 10px; }
</style></head><body>${body}</body></html>`;

/** The activities a course may still choose, and those already used by another assignment there. */
async function choices(platformKey: string, linkKey: string, testMode: boolean) {
  // The activities instructors made on the Activities page, ready ones only (WP8 part B), plus
  // the lifecycle test activity in a test course.
  const [offered, inCourse, testRecipe] = await Promise.all([
    offeredActivities(),
    bindingDb.listForContext(platformKey, contextPart(linkKey)),
    testMode ? recipeDb.getActiveRecipe(TEST_LIFECYCLE_MODULE_ID) : Promise.resolve(null),
  ]);
  const modules = testRecipe ? [...offered, { moduleId: TEST_LIFECYCLE_MODULE_ID, moduleTitle: testRecipe.moduleTitle }] : offered;
  const usedBy = new Map<string, string>();
  for (const r of inCourse) {
    if (r.linkKey !== linkKey && r.activityId && !r.linkKey.startsWith('#')) usedBy.set(r.activityId, r.resourceLinkTitle ?? 'another assignment');
  }
  return modules.map(m => ({ ...m, usedBy: usedBy.get(m.moduleId) }));
}

export async function renderPicker(ticket: string, t: SetupTicket, error?: string): Promise<string> {
  const list = await choices(t.platformKey, t.linkKey, t.testMode);
  const options = list.map(m => m.usedBy
    ? `<label class="used"><input type="radio" name="activityId" value="${esc(m.moduleId)}" disabled> ${esc(m.moduleTitle)}
         <span class="muted">— already used by “${esc(m.usedBy)}” in this course</span></label>`
    : `<label><input type="radio" name="activityId" value="${esc(m.moduleId)}" required> ${esc(m.moduleTitle)}</label>`).join('\n');
  const where = t.titles.resourceLinkTitle
    ? `the assignment <strong>${esc(t.titles.resourceLinkTitle)}</strong>${t.titles.contextTitle ? ` in <strong>${esc(t.titles.contextTitle)}</strong>` : ''}`
    : 'this assignment';
  return page('Set up this assignment', `
<h1>Set up this assignment</h1>
<p>CAP doesn't know yet which activity ${where} should open. Choose one. Every later launch of this assignment will go straight to it.</p>
${error ? `<p class="error">${esc(error)}</p>` : ''}
<form method="post" action="setup">
  <input type="hidden" name="ticket" value="${esc(ticket)}">
  ${options || '<p class="muted">No published activities.</p>'}
  <button type="submit">Save</button>
</form>
<p class="muted">Each activity can be used by one assignment per course. To change this later, use the admin app (Instructor → Canvas assignments).</p>`);
}

/** What a student sees on an unmapped assignment outside a test course. No ticket, no choices. */
/** A launch of a module that has no fixed check-in questions yet (WP8 part A). */
export function renderNotReady(): string {
  return page('Not ready yet', `<h1>This activity isn't ready yet</h1>
<p>It's still being prepared. Please check back later, or let your instructor know.</p>`);
}

export function renderNotSetUp(): string {
  return page('Not set up yet', `<h1>This assignment isn't set up yet</h1>
<p>Your instructor hasn't connected this assignment to its activity yet. Please try again later, or let your instructor know.</p>`);
}

export async function handleSetup(req: Request, res: Response): Promise<void> {
  const ticket = req.body?.ticket;
  const t = await readSetupTicket(ticket);
  if (!t) {
    res.status(400).send(page('Setup expired', `<h1>This setup page has expired</h1>
<p>Open the assignment from Canvas again to continue.</p>`));
    return;
  }
  const activityId = typeof req.body?.activityId === 'string' ? req.body.activityId : '';
  const list = await choices(t.platformKey, t.linkKey, t.testMode);
  const chosen = list.find(m => m.moduleId === activityId);
  if (!chosen) { res.status(400).send(await renderPicker(ticket, t, 'Choose one of the activities listed.')); return; }

  const ref = linkRef(t.platformKey, t.linkKey);
  const result = await bindingDb.bind(t.platformKey, t.linkKey, activityId, 'canvas-setup', new Date().toISOString(),
    { mustExist: false, onlyIfUnbound: true, titles: t.titles });

  if (result === 'taken') {
    res.status(409).send(await renderPicker(ticket, t, `“${chosen.moduleTitle}” is already used by another assignment in this course. Choose another.`));
    return;
  }
  if (result === 'already_bound' || result === 'conflict') {
    const now = await bindingDb.get(t.platformKey, t.linkKey);
    res.status(409).send(page('Already set up', `<h1>This assignment is already set up</h1>
<p>It opens <strong>${esc(now?.activityId ?? 'an activity')}</strong>. Open it from Canvas again to start. To change it, use the admin app.</p>`));
    return;
  }
  logger.info(EVENTS.ACTIVITY_BINDING_CHANGED, { linkRef: ref, from: null, to: activityId, by: 'canvas-setup' });
  res.send(page('Assignment set up', `<h1>Done</h1>
<p>This assignment now opens <strong>${esc(chosen.moduleTitle)}</strong>.</p>
<p>Open the assignment from Canvas again (or reload the Canvas page) to start it.</p>`));
}
