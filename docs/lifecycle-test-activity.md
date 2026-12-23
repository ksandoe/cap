# The lifecycle test activity

A placeholder activity for testing the **structure** (the Canvas launch, the landing page in the frame, the new tab, and grade return) without doing the simulator or the conversation. The real activity takes too long to test with, and a bug in it should not stop work on the platform around it.

**It is off by default and works only where `TEST_ACTIVITY=on`.** It is permanent code, not a throwaway: switch it on to test, off when done.

## What a tester sees
1. Click the assignment in Canvas. The **landing page** appears in the frame, as for a real activity.
2. Click its button. A **new tab** opens with a placeholder page, "What did the student do?", and four choices:

| Choice | What it does on CAP's side | Landing page afterwards |
|---|---|---|
| **Passed / completed** | Runs the real completion path: posts a score of **1.0**, ends the session | "Completed", with the grade line and "Open the activity again" while the session is live |
| **Completed, not passed** | The same with a score of **0.0** | "Completed" |
| **In progress** | Marks the session as started | "In progress" |
| **Complete reset** | Deletes the session and the test activity's completion record (B3), so the next click starts fresh | not started |

3. The tab **closes itself**. If the browser refuses (it only lets a script close a tab it opened), the page says so and asks you to close it.
4. Exception: if the **grade post fails**, the tab stays open and shows why (see "When the grade post fails" below), because a failed post is the thing being tested.

With `CANVAS_MODE=stub` the grade is only logged, and the page says so. With `CANVAS_MODE=live` it is sent.

## When the grade post fails
The page shows a red box with:
- the **step** that failed (as named by the grade client, for example `token` or `post`; `request` or `unknown` means the client did not say),
- the **HTTP status** Canvas answered with (or "no answer from Canvas"),
- a short **message**, any network code, and the **start of Canvas's answer**,
- how long the post took.

Everything shown is **redacted** by the server: tokens, private keys, e-mail addresses and the path of any address are removed (the host stays, since it says where the post went), and long answers are cut. This text is returned **only** by the lifecycle test route. Real completion never returns it to a browser.

The test session is **kept** after a failure, with its grade details held server-side, so you can **fix, deploy, and click "Post the grade again"** without launching from Canvas again. It posts the same score. On success the session ends as usual. **Complete reset** removes it. A relaunch from Canvas starts a fresh session and leaves the kept one to expire. (Real completion is different: it still deletes the session whatever the grade post does. The durable record that fixes that is task B3.)

**For the grade client (task B4):** throw a `GradeError` that names the step, so this page can say which one failed. It is in `services/grade/gradeDiagnostics.ts`:
```ts
throw new GradeError('token', { status: res.status, body: res.data });
throw new GradeError('lineitem-host', { message: 'The grade address is not on Canvas' });
```
An axios error thrown without wrapping still works: its status and body are read, with the step shown as `request`.

## What it will not do (each is tested)
- **It never touches a real activity.** The buttons work only on a session of the module `lifecycle-test`. Any other session gets a 403 and is left alone, even when the token claims the test module but the stored session is a real one.
- **It writes no research record and issues no badge.** Passing runs the real completion path (grade, then session removal on success) but skips the de-identified evaluation record and the badge. Post again does the same.
- **It takes no SAP account** and has no parameters.
- **Reset clears CAP's records only.** It does **not** clear Canvas's gradebook. A score already posted stays in Canvas until you clear it there.
- **When off,** the module cannot be launched (the launch fails, and the log says `TEST_ACTIVITY_DISABLED`), the route answers 403 `TEST_ACTIVITY_DISABLED`, and the module is hidden from the developer launchpad's list.
- **While on,** every start of the function logs a `TEST_ACTIVITY_ENABLED` warning, so it is not left on unnoticed.

## Turning it on for the deployed function (Kent, in the Lambda console)
1. **Devin** seeds the module once: `SEED_ONLY_MODULE=lifecycle-test` with the usual seed command (see `infra/aws-setup.md`), then redeploys. A full seed never adds it, so the admin app shows no stray module.
2. In the Lambda console, Configuration, Environment variables, **Edit** (never the `--environment` command, which replaces every variable):
   - add `TEST_ACTIVITY` = `on`
3. Use a Canvas assignment of its own for the test (A7, `docs/decisions/2026-12-activity-binding.md`). The first time you open it, choose the lifecycle test activity on the setup page; later launches open it directly. Other assignments keep their own activities.
4. **Switch off when done:** set `TEST_ACTIVITY` to `off` or delete it. Environment changes apply to the next request; no redeploy. While off, the test assignment's launch fails with `TEST_ACTIVITY_DISABLED`.

## Locally
Set `TEST_ACTIVITY=on` in `packages/backend/.env`, start the dev server, and open the developer launchpad's `/dev/launch?moduleId=lifecycle-test&persona=<name>` (add `&landing=1` for the framed landing page). The module also appears in the launchpad's list while the switch is on.

## Testing the AI key is separate
The conversation is skipped here, so this does not exercise the model. Test the key in the admin app: open a module's Conversation guidance and use "Generate a draft with the AI".

## For developers
- Code: `config/testActivity.ts` (the switch), `services/test/testActivityService.ts` (the four actions), `routes/testActivity.ts` (`POST /test-activity/:action`), `finishSession` in `orchestratorService.ts` (the completion tail shared with real completion), the test branch in `createSession`, and `TestActivityPage.tsx` with a redirect in `LaunchPage.tsx` on the frontend.
- Tests: `tests/testActivity.test.ts`.
- **Grade return is tested against the real dev Canvas with this activity** (Kent, 2026-11-29; see work package 6, Part B). The dev course has only Aliyah, David and Kent enrolled. With `CANVAS_MODE=live` set in the Lambda console, and once the grade client (task B4) exists, Passed and Completed not passed post to the real gradebook. Before B4, live mode only produces a failed post, which the page reports. Reset does not clear it: clear a test score in the Canvas gradebook.
- The completion record (work package 6, task B3) is written by pass, fail and "Post the grade again" (they all run `finishSession`), and **reset deletes it**, for the test activity only, so the landing page's "completed" state can be tested from a clean start. Reset can delete it even after a successful pass has already ended the session, because the signed token names the learner.
