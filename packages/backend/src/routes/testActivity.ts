/**
 * testActivity.ts — The lifecycle test activity's one route (docs/lifecycle-test-activity.md)
 *
 * POST /test-activity/:action   — action is pass | fail | in-progress | reset
 *
 * Behind authMiddleware like every student route. Refuses everything with 403
 * TEST_ACTIVITY_DISABLED unless the token was issued at a launch in a test course
 * (docs/decisions/2026-12-test-mode.md).
 */
import { asyncRouter } from '../middleware/asyncRouter';
import { TEST_ACTIVITY_ACTIONS, type TestActivityAction } from '@cap/shared';
import { performTestAction, TestActivityError } from '../services/test/testActivityService';

export const testActivityRouter = asyncRouter();

testActivityRouter.use((req, res, next) => {
  if (req.session?.testMode !== true) {
    res.status(403).json({ error: { code: 'TEST_ACTIVITY_DISABLED', message: 'The lifecycle test activity works only in a test course.' } });
    return;
  }
  next();
});

testActivityRouter.post('/:action', async (req, res) => {
  const action = req.params.action as TestActivityAction;
  if (!(TEST_ACTIVITY_ACTIONS as readonly string[]).includes(action)) {
    res.status(400).json({ error: { code: 'UNKNOWN_ACTION', message: `Unknown action. Use one of: ${TEST_ACTIVITY_ACTIONS.join(', ')}.` } });
    return;
  }
  try {
    res.json(await performTestAction(req.session!, action));
  } catch (err) {
    if (err instanceof TestActivityError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    throw err;
  }
});
