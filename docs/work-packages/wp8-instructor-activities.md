# Work package 8: check-in questions at authoring, and instructor activities

**Status:** agreed with Kent 2026-12-24. Part A merged 2026-12-24 (PR 120); part B merged 2026-12-24 (PR 121). **Both deployed on the dev servers 2026-12-24** (student `cap-demo-api` v20, admin `cap-admin-api` v4; see "Deploy record"). Written by Claude as the architect. Who builds which task is Kent's call.
**Design:** `docs/decisions/2026-12-instructor-activities.md`. Read it first: it says what was decided and why, and this page says what to build and how to know it works.
**Deadline:** before the readiness protocol (target 2027-01-06), so Aliyah tests what students will use, and well before instructors set up assignments for the term (classes begin 2027-01-25).

## Order

Part A (check-in) is small and independent; build it first. Part B (activities) follows. B1 comes before everything else in part B.

| Task | What | Depends on |
|---|---|---|
| A1 | Generating a module also drafts its check-in questions | |
| A2 | Publish requires valid check-in questions | |
| A3 | Students never trigger generation; incomplete modules do not start | A2 |
| A4 | Author's module list marks incomplete modules | A3 |
| B1 | Activity fields; the recipe is found through the activity | |
| B2 | Admin API for activities | B1 |
| B3 | Instructor → Activities page; Surveys and Thresholds move there | B2 |
| B4 | Setup page and Assignments page offer activities | B1, A3 |
| B5 | Dashboards and research export by activity | B1 |
| B6 | Docs and the pre-launch list | all |

## A1. Generate drafts the check-in questions

In `authoringService.generate`, after the main call, make the check-in call (`compileContext(draft).checkinSystemPrompt`, as `previewCheckin` does) and store the cleaned result (`cleanCheckinQuestions`) as `checkinQuestions`, adding it to `aiFields`. A failure of this second call is logged and leaves the questions empty; the draft is still returned.

**Done when:** a generated draft opens with seven check-in questions marked as AI-written; with the second call made to fail, the draft still comes back and the editor says the questions need generating. Tests use the mock AI.

## A2. Publish requires check-in questions

`validateForPublish` (server) and `completeness` (wizard) refuse a module with no check-in questions, or with questions that fail `validateCheckinQuestions`. Survey recipes and the lifecycle test module are exempt. `upsertRecipe` (`POST /admin/recipe`) applies the same rule, so it cannot be bypassed.

**Done when:** publishing without questions fails in both places with a message naming the Conversation step; publishing with valid questions works as before. Tests cover the server paths.

## A3. No generation for students; incomplete modules do not start

- `generateCheckinQuestions` returns the fixed questions or `409 CHECKIN_NOT_READY`. Remove its model call and the mock fallback from that path.
- Add `moduleComplete(recipe)` (shared): true for a survey, the lifecycle test, or a recipe with valid fixed questions.
- At launch, an activity whose module is incomplete shows "This activity isn't ready yet. Check back later." No session is created and no SAP account or simulator instance is taken. Log `ACTIVITY_NOT_READY` with the activity ID only.
- The setup page leaves out incomplete modules (B4 replaces the list with activities; keep the rule).

**Done when:** a module without fixed questions cannot be launched or chosen, and nothing is created when someone tries; a module with them works unchanged; no student path calls the model for check-in questions (a test fails if one does).

## A4. Incomplete modules in the author's list

Author → modules shows "Incomplete: no check-in questions" on such a module, with a link that opens it in the wizard at the Conversation step.

**Done when:** the seeded local store shows a module without questions as incomplete, and publishing a version with questions clears the mark.

## B1. Activity fields; the recipe through the activity

- `ModuleConfig` gains `source`, `recipeModuleId`, `title`, `description`, `retired`, `createdAt`, `createdBy` (design §4a). The key stays `moduleId` and means the activity ID.
- Add `activityRecipeId(cfg, activityId)` = `cfg.recipeModuleId ?? activityId`, and `activityDisplay(cfg, recipe)` for the title and description.
- `createSession` stores `recipeModuleId` on the session. Every recipe or parameter lookup uses `session.recipeModuleId ?? session.moduleId`: `assessmentService` (three), `orchestratorService` (recipe at creation, parameters on the new, resume and retry paths), `evalDb` writes.
- The student's `GET /recipe/:id` resolves the activity, returns its module's recipe, and overlays the activity's title and description.

**Done when:** an activity `sales-sim-test` whose `recipeModuleId` is the Sales module runs end to end (landing, check-in, simulator, conversation, evaluation, grade), with its completion, resume and simulator instance keyed by `sales-sim-test`; a legacy activity (no `recipeModuleId`) works unchanged; two activities from one module keep separate completions for one learner. A guard test fails if a recipe lookup uses the activity ID directly.

## B2. Admin API for activities

`requireRole(['instructor'])`:

- `GET /admin/activities` → every activity with its status (ready, module incomplete, retired), source details and the count of mapped assignments; plus published modules that are not yet activities (legacy, for "Make it an activity").
- `POST /admin/activities` → create. Body: `source` (`module` or `survey`), `title` (1 to 200), `description` (1 to 2000), and for a module `recipeModuleId` (published and complete), `activityKind` (`sim` only if the module has a simulator assignment, else `live`), thresholds; for a survey `surveyAddress` (allowlist). The server makes the ID.
- `PUT /admin/activities/:id` → change title, description, thresholds, survey address. Changing `recipeModuleId` or `activityKind` is refused with `409 ACTIVITY_IN_USE` once any assignment is mapped to it.
- `POST /admin/activities/:id/retire` → `{ retired: boolean }`.
- `POST /admin/activities/:id/adopt` → for a legacy module or survey row: fills in `source`, title and description, keeping the ID.
- Logged: `ACTIVITY_CREATED`, `ACTIVITY_CHANGED`, `ACTIVITY_RETIRED` with the ID and who; never the survey address in full (host only).
- `GET/POST /admin/surveys` and `/admin/module-config` stay working for one release and are then removed (note it in the PR).

**Done when:** each validation has a test; an author-only account gets 403; the role matrix in `adminRoles.test.ts` lists the new routes.

## B3. The Activities page

Instructor → Activities, as design §4b: the list, "Add an activity" (two sources), edit, retire, and the legacy section. Author → Surveys and Instructor → Thresholds link to it, then are removed from the menus.

**Done when:** in the local preview, an instructor can add a module activity and a survey activity, edit thresholds, see "locked" on the source once an assignment is mapped, and retire one; an author-only account does not see the page.

## B4. Setup page and Assignments page offer activities

Both list activities that are not retired and are ready. The lifecycle test is still added only in a test course. The one-assignment-per-activity-per-course lock is unchanged (activity ID).

**Done when:** a new activity appears on the setup page and maps; a retired one and one whose module is incomplete do not appear; an assignment mapped to a retired activity still launches. Existing `activityBinding` and `testMode` tests still pass.

## B5. Dashboards and research export

Instructor sessions, evaluations and thresholds views group and label by activity. Evaluation records gain `recipeModuleId`; the research export adds `activityId` and `recipeModuleId` columns.

**Done when:** two activities from one module show separately in the instructor views and the export carries both IDs.

## B6. Docs

Update `docs/decisions/2026-11-fixed-checkin.md` (fallback removed), `docs/decisions/2026-12-activity-binding.md` (choices are activities), `docs/decisions/2026-12-survey-launch.md` (surveys made on the Activities page), `docs/qualtrics-survey-setup.md` (where to create the survey), the pre-launch list (new row: instructors create activities and enter survey addresses), and this page's status.

## Deploy steps (when part A, or parts A and B, are merged)

1. **Before deploying part A,** list the deployed modules and check which have fixed check-in questions. Any without them stop starting for students at deploy; have Parand or Kent publish versions with questions first, or accept that they are unavailable until then.
2. Deploy both functions. No new table, no new index, no environment variable.
3. After part B: in the admin app, make the existing modules and the survey activities ("Make it an activity" on Instructor → Activities), and check the dev course's assignments still launch. Assignments already mapped to a module keep launching before and after this step; until it is done, the setup page offers nothing but the activities seeded by name.
4. The admin function's role needs `dynamodb:Scan` on `cap-module-config` (the Activities page lists every row). If the role grants `cap-*` tables already, nothing changes.
5. `/admin/surveys` and `/admin/module-config` stay for one release and then go; the admin app no longer calls them.

## Deploy record (2026-12-24, Devin)

- **Check before deploying.** Both Sales modules had no check-in questions (`sim-sales-process` v1 and `demo-sales-process` v1, `checkin=0`), so part A would have stopped both. `begin-survey` (a survey) and `lifecycle-test` are exempt. The admin role (`cap-admin-lambda-role`) already allowed every DynamoDB action on `cap-*` tables, so step 4 needed nothing.
- **Kent's decision:** give both modules the seven drafted Sales check-in questions from the repo, the same ones local development and the tests use, before deploying. Parand still owns their final wording (`docs/decisions/2026-11-fixed-checkin.md`); she changes them by publishing a new version of each module.
- **How they got there.** `sim-sales-process` was re-seeded (`SEED_ONLY_MODULE`), which overwrote version 1 and left its config at 60/40 with `pilot-sales-process`. For `demo-sales-process` the re-seed wrote nothing Devin needed, so Devin added the same questions to its active version 1 and set its thresholds to 60/40 with a conditional update. (The re-seed ran from a checkout still at `7716587`, before WP8, where the seed had neither; main's seed carries both, so a future re-seed keeps them.) Its thresholds had been 59/39, probably a test save; Kent chose 60/40.
- **Before the deploy, re-scanned:** both Sales modules at version 1 with 7 check-in questions and 60/40.
- **Deployed:** student `cap-demo-api` v20, admin `cap-admin-api` v4, both built from `13390cb` (Devin confirmed: clean tree). Rollback zips for v19 and v3 are on Kent's machine.
- **Smoke checks:** `/health` 200 on both; the student and admin apps load; `GET /admin/activities` and `GET /admin/surveys` without a token answer 401 (the routes exist); clean cold starts, with the expected test-mode warning on the student function.
- **Still to do (Kent):** on Instructor → Activities, **Make it an activity** for each module listed as not an activity yet (`begin-survey`, and probably both Sales modules, since the pre-WP8 seed and Devin's update wrote no activity fields), then open the dev course's three assignments to check they still launch.
