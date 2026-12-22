/**
 * activityBinding.ts — chooses the activity for a VERIFIED launch (task A7).
 *
 * Order:
 *   1. a custom parameter (activity_id or module_id), if Canvas ever sends one;
 *   2. the placement's binding in cap-activity-bindings (set by staff in the admin app);
 *   3. LTI_DEFAULT_ACTIVITY_ID, a transitional fallback (remove it in production, so an
 *      unbound placement is refused instead of guessed);
 *   4. otherwise none: the launch is refused with an "not set up yet" page.
 *
 * Any launch that did not come from a binding records the placement as "seen", with the
 * course and assignment titles, so staff can find and bind it. Recording never breaks a launch.
 * Only call this after launchVerification has accepted the token: the rows it writes come from
 * the token's claims.
 */
import { createHash } from 'crypto';
import { bindingDb } from '../../db/bindingDb';
import { logger } from '../eventLogger';
import { EVENTS } from '@cap/shared';

export const CONTEXT_CLAIM       = 'https://purl.imsglobal.org/spec/lti/claim/context';
export const RESOURCE_LINK_CLAIM = 'https://purl.imsglobal.org/spec/lti/claim/resource_link';
export const DEPLOYMENT_CLAIM    = 'https://purl.imsglobal.org/spec/lti/claim/deployment_id';

export type ActivitySource = 'custom' | 'binding' | 'default';

const enc = (v: unknown) => encodeURIComponent(String(v ?? ''));

/** The binding table's key for a launch: iss|deployment_id and context_id|resource_link_id. */
export function bindingKeys(claims: Record<string, any>): { platformKey: string; linkKey: string } {
  return {
    platformKey: `${enc(claims.iss)}|${enc(claims[DEPLOYMENT_CLAIM])}`,
    linkKey:     `${enc(claims[CONTEXT_CLAIM]?.id)}|${enc(claims[RESOURCE_LINK_CLAIM]?.id)}`,
  };
}

/** A short, non-reversible reference to a placement, for log lines. */
export const linkRef = (platformKey: string, linkKey: string) =>
  createHash('sha256').update(`${platformKey}\n${linkKey}`).digest('hex').slice(0, 12);

/** Titles are shown to staff only. Strip control characters and bound the length. */
export function cleanTitle(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
  return t || undefined;
}

function fromCustom(custom: Record<string, unknown>): string | undefined {
  const v = custom.activity_id ?? custom.module_id;
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

export async function resolveActivity(
  claims: Record<string, any>, custom: Record<string, unknown>,
): Promise<{ moduleId?: string; source?: ActivitySource; linkRef: string }> {
  const { platformKey, linkKey } = bindingKeys(claims);
  const ref = linkRef(platformKey, linkKey);

  const fromLaunch = fromCustom(custom);
  if (fromLaunch) return { moduleId: fromLaunch, source: 'custom', linkRef: ref };

  // A binding is required to open an activity once the default is removed, so a failed read
  // is an error, not "unbound": it must not silently fall through to the default.
  const binding = await bindingDb.get(platformKey, linkKey);
  if (binding?.activityId) return { moduleId: binding.activityId, source: 'binding', linkRef: ref };

  try {
    await bindingDb.noteSeen(platformKey, linkKey, {
      contextTitle:      cleanTitle(claims[CONTEXT_CLAIM]?.title),
      resourceLinkTitle: cleanTitle(claims[RESOURCE_LINK_CLAIM]?.title),
    }, new Date().toISOString());
  } catch (err) {
    logger.warn(EVENTS.LTI_LINK_NOT_RECORDED, { linkRef: ref, error: (err as any)?.name ?? 'Error' });
  }

  const fallback = process.env.LTI_DEFAULT_ACTIVITY_ID?.trim();
  if (fallback) return { moduleId: fallback, source: 'default', linkRef: ref };
  return { linkRef: ref };
}
