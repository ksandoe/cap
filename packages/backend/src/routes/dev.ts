/**
 * dev.ts — Development / demo routes ("Canvas launchpad").
 *
 * Mounted when NODE_ENV !== 'production' OR ENABLE_DEV_ROUTES=true.
 * The latter exists so a deployed demo build can expose the launchpad
 * while campus LTI registration is pending. NEVER enable in production —
 * these routes create sessions without LTI JWT validation.
 *
 * GET /dev/modules                    — list launchable modules (active recipes)
 * GET /dev/launch?moduleId&persona    — simulate a Canvas LTI launch: create or
 *                                       resume a session for a synthetic
 *                                       identity and redirect to the SPA with
 *                                       a session token, exactly as the real
 *                                       LTI launch does.
 *
 * Personas map to stable canvasUuids so resume/retry behavior is demoable:
 * relaunching the same module as the same persona resumes their session.
 */
import { Router, Request, Response } from 'express';
import { asyncRouter } from '../middleware/asyncRouter';
import { createSession }        from '../services/orchestrator/orchestratorService';
import { LOCAL_DEMO_MODULE_ID } from '../db/localStore';
import { recipeDb }             from '../db/recipeDb';
import { logger }               from '../services/eventLogger';
import { EVENTS, TEST_LIFECYCLE_MODULE_ID } from '@cap/shared';
import { serverMode }           from '../config/capMode';
import { loadActivities }       from '../services/activity/activityCatalog';
import { issueLaunchCodeForToken } from '../services/identity/launchCode';

export const devRouter = asyncRouter();

// Demo personas — stable identities so each "student" keeps their own session
const PERSONAS: Record<string, string> = {
  alex:  'dev-alex',
  blair: 'dev-blair',
  casey: 'dev-casey',
};

/** The launchpad has no Canvas course, so the server's mode decides whether the lifecycle test
 *  activity is offered (docs/decisions/2026-12-test-mode.md). */
export const launchpadModules = <M extends { moduleId: string }>(modules: M[]): M[] =>
  modules.filter(m => serverMode() === 'test' || m.moduleId !== TEST_LIFECYCLE_MODULE_ID);

devRouter.get('/modules', async (_req: Request, res: Response) => {
  // Published modules (legacy activities) and the activities made on the Activities page (WP8 part B).
  const [modules, { activities }] = await Promise.all([recipeDb.listActiveModules(), loadActivities()]);
  const ids = new Set(modules.map(m => m.moduleId));
  const extra = activities.filter(a => !ids.has(a.activityId)).map(a => ({ moduleId: a.activityId, moduleTitle: a.title }));
  res.json({ modules: launchpadModules([...modules, ...extra]) });
});

devRouter.get('/launch', async (req: Request, res: Response) => {
  const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:3000';
  try {
    const moduleId = (req.query.moduleId as string) || LOCAL_DEMO_MODULE_ID;
    const persona  = (req.query.persona as string) || 'alex';
    const canvasUuid = PERSONAS[persona] ?? `dev-${persona}`;

    // ?key= simulates the opaque session key the platform stores in the
    // grade column and sends back on relaunch — resume without identity.
    const key = (req.query.key as string) || undefined;

    const { sessionToken, redirectPhase, sessionKey } = await createSession({
      canvasUuid,                          // stable identity → resume works across relaunches
      ltiContextId:       `dev-context-${moduleId}`,
      ltiResourceLinkId:  'dev-resource-link',
      agsEndpoint:        'local-dev',
      lisResultSourcedId: 'local-dev',
      moduleId,
    }, { sessionKey: key });
    // &key=+&persona= ride along so the student SPA can "return" the key to
    // the launchpad's localStorage — standing in for the Canvas grade column.
    const instructor = req.query.instructor === '1' ? '&instructor=1' : '';
    // ?landing=1 sends the browser to the landing page, as a Canvas assignment launch does.
    const page = req.query.landing === '1' ? '/landing' : '/launch';
    // A one-time code, never the session token, as a real launch does (A3, launchCode.ts).
    const code = await issueLaunchCodeForToken(sessionToken);
    res.redirect(`${frontendUrl}${page}?code=${code}&phase=${redirectPhase}&key=${sessionKey}&persona=${persona}${instructor}`);
  } catch (err) {
    logger.error(EVENTS.LTI_LAUNCH_FAILED, { error: String(err), source: 'dev-launch' });
    const code = err instanceof Error ? err.message : 'UNKNOWN';
    res.redirect(`${frontendUrl}/error?code=${encodeURIComponent(code)}`);
  }
});
