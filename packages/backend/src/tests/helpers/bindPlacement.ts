/**
 * bindPlacement.ts — map a fake-platform placement to an activity, as the setup page would.
 * Tests that launch without a custom parameter need their placement mapped first (A7: there is
 * no default activity). Call after the app is imported and the local store seeded.
 */
import { PLATFORM, DEPLOYMENT, CLAIM } from './fakePlatform';

export async function bindPlacement(activityId: string, ctx = 'ctx-1', link = 'link-1'): Promise<void> {
  const { bindingDb } = await import('../../db/bindingDb');
  const { bindingKeys } = await import('../../services/lti/activityBinding');
  const { platformKey, linkKey } = bindingKeys({
    iss: PLATFORM, [CLAIM.deployment]: DEPLOYMENT,
    [CLAIM.resourceLink]: { id: link }, [CLAIM.context]: { id: ctx },
  });
  const r = await bindingDb.bind(platformKey, linkKey, activityId, 'test', new Date().toISOString(),
    { mustExist: false, onlyIfUnbound: false });
  if (r !== 'ok') throw new Error(`bindPlacement: ${r}`);
}
