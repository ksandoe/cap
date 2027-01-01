# Decision: check-in questions made at authoring, and activities that instructors create

**Date:** 2026-12-24. Requested by Kent. **Status:** decided by Kent (§1 and §7); the rest is Claude's design as architect. Part A (check-in) and part B (activities) merged and deployed on the dev servers 2026-12-24 (student v20, admin v4; record in the work package). The work is in `docs/work-packages/wp8-instructor-activities.md`.

## 1. What Kent decided (2026-12-24)

1. **Check-in questions are made during authoring, never when a student starts.** Generating a module drafts its check-in questions along with everything else; the author edits them; **Publish refuses a module without them** (Kent).
2. **Published modules that have no fixed check-in questions are incomplete** until Parand or Kent generates and publishes them. They are not offered to instructors and do not start for students (Kent).
3. **Instructors create activities** on a new Instructor → Activities page. An activity comes from **an authored module or a Qualtrics survey**; more kinds can follow later (Kent).
4. **These activities are the choices** an instructor sees when opening an unmapped Canvas assignment, which is how assignments are set up before the term starts (Kent).
5. **One authored module can back many activities**, for example the same module once on the simulator and once on live SAP, or with different passing thresholds (Kent).

## 2. Where things stand today

- **Check-in.** Fixed check-in questions exist since November (`docs/decisions/2026-11-fixed-checkin.md`): the wizard's Conversation step has a Check-in questions editor with "Generate a draft with the AI". They are optional. A module published without them gets new questions generated **for every student at every start**. That generation uses only the module (title, description, outcomes, key concepts), nothing about the student, so it adds a model call and makes answers impossible to compare, with no personalisation in return.
- **Activities.** An activity is a module ID. Its settings (simulator or live, simulator assignment, survey address, passing thresholds) sit in that module's row of `cap-module-config`. Authors add surveys under Author → Surveys; the simulator settings are set only by seeding. The Canvas setup page offers every published module. The instructor's Modules page is a placeholder.

## 3. Check-in questions at authoring

- **Generate drafts them.** After the main generation call, the authoring service makes the check-in call (the same prompt the "Generate a draft" button uses) on the new draft and stores the result as the draft's `checkinQuestions`, marked as AI-written. If that call fails, the draft still comes back, and the editor says the questions still need generating.
- **Publish requires them.** The wizard and the server both refuse to publish a module with no check-in questions, or with questions that fail `validateCheckinQuestions`. The message names the step to fix.
- **Students never trigger generation.** `POST /assessment/checkin-questions` returns the module's fixed questions, and nothing else. The per-session generation path is removed from the student function. The author's preview call (admin function) keeps the prompt.
- **Incomplete modules.** A published module whose active version has no valid check-in questions is *incomplete*:
  - Author → modules list shows it as "Incomplete: no check-in questions", with a link to open it in the wizard.
  - It cannot be the source of a new activity.
  - An activity that already uses it is not offered on the setup page. A student who launches it sees "This activity isn't ready yet. Check back later." No session starts and no SAP account is taken.
  - Fixing it means opening the module in the wizard, generating or writing the questions, and publishing a new version.
- **Exempt:** survey activities (no check-in at all) and the lifecycle test activity.
- **Before deploying:** list the deployed modules and check which have fixed questions. The deployed Sales module had none unless Parand published a version with them or it was re-seeded (`2026-11-fixed-checkin.md`, rollout notes). Every module without them stops working for students at deploy, by design.

## 4. Activities

### 4a. An activity is a row in `cap-module-config`, keyed by activity ID

That table already holds exactly the per-activity settings, and every service that needs them already reads it by the ID the session carries. So the design keeps the table and the session field, and adds what is missing:

| Field | Meaning |
|---|---|
| `moduleId` (key) | The **activity ID**. Existing rows keep their module ID as their activity ID. |
| `source` | `module` or `survey`. Absent on a legacy row. |
| `recipeModuleId` | For a `module` activity, the authored module it uses (always its latest published version, as today). Absent means the activity ID is the module ID (legacy). |
| `title`, `description` | What students and instructors see. A legacy row falls back to the module's title and description. *Changed 2026-12-31 (`2026-12-canvas-owns-assignment-text.md`): the landing page shows neither, and the description is an optional note for staff.* |
| `retired` | Hidden from the setup page and the Activities list's default view; assignments already mapped to it keep working. |
| `createdAt`, `createdBy` | Who made it. |
| `activityKind`, `simAssignmentId`, `surveyAddress`, `overallMin`, `dimensionFloor` | As today, now set per activity. |

- **The session's `moduleId` already means the activity.** Completion records, the resume index (`canvasUuid-moduleId-index`), bindings, simulator instances and survey tickets all key on it today. That stays. What changes is that the **recipe** is found through the activity: a new session stores `recipeModuleId`, and every recipe or parameter lookup uses `session.recipeModuleId ?? session.moduleId`. There are about eight such lookups (assessment service, orchestrator, parameters).
- **No new table, no new index, no data migration.** Everything already mapped, started or completed keeps working, because a legacy activity's ID is its module ID.
- **New activity IDs** are made from the title plus four random characters, for example `sales-process-sim-k3f9`. They never change. They match the existing ID rule (3 to 63 lower-case letters, digits or hyphens).
- **The student's `GET /recipe/:id`** treats the ID as an activity, returns its module's recipe, and puts the activity's title and description in place of the module's.

### 4b. The Activities page (Instructor → Activities)

- **List:** title, source (module and its version, or the survey's host), simulator or live, thresholds, how many assignments use it, and status: Ready, Module incomplete, or Retired.
- **Add an activity:**
  - *From an authored module:* choose a published, complete module; give a title and description (prefilled from the module); choose simulator or live (simulator only where the module has a simulator assignment); thresholds (prefilled with the defaults).
  - *Qualtrics survey:* title, description and address. The address must still be https on a host in `SURVEY_HOST_ALLOWLIST`.
- **Edit:** title, description, thresholds and survey address at any time. The source module and simulator/live are **locked once any assignment is mapped to the activity**, because a change would alter what students already started. To change them, add a new activity.
- **Retire:** hides it from the setup page. There is no delete, because completions and evaluations refer to the ID.
- **Existing modules and surveys** appear as legacy activities with a "Make it an activity" action that fills in `source`, title and description on the existing row, keeping the module's ID. Assignments in the dev course keep working whether or not this is done.
- **Who:** the `instructor` role, as for thresholds and assignments today. Every create, change and retirement is logged with who (`ACTIVITY_CREATED`, `ACTIVITY_CHANGED`, `ACTIVITY_RETIRED`).
- **Moves here:** Author → Surveys (surveys become activities; a new survey no longer needs a placeholder recipe) and Instructor → Thresholds (thresholds are an activity setting).

### 4c. The setup page and the Assignments page

Both offer **activities**, not modules: not retired, and ready (a survey with an address, or a module activity whose module is published and complete). The lifecycle test activity is still added only in a test course. The rule of one assignment per activity per course stays, by activity ID; two activities from the same module can both be used in one course.

### 4d. Dashboards and research data

- Instructor views of sessions, evaluations and thresholds are grouped by activity.
- Evaluation records gain `recipeModuleId`, so research can compare students across activities that use the same module. The research export adds both IDs. Arash should know that one module can now appear under several activities.

## 5. Alternatives rejected

- **A separate activities table, with an `activityId` field on sessions and a new resume index.** Cleaner names, but it needs a new table, a new index on `cap-sessions` and a migration of live data weeks before the term. The module-config table is already per activity in everything but name.
- **One activity per module** (Kent chose many).
- **Generating the questions once at a student's first start and saving them.** Unreviewed content would reach students; rejected in November and again by Kent now.
- **Letting incomplete modules skip the check-in.** The conversation would have no check-in profile, and the data would be inconsistent across students (Kent).
- **Authors keep creating surveys.** Kent chose to move surveys to the Activities page: authors make content, and choosing how it is used in a course (simulator or live, thresholds, which survey) is the instructor's job.

## 6. For David's review

- Instructors, not only authors, can now enter survey addresses. The allowlist is still enforced on every save and every launch.
- Activity titles and descriptions are instructor-written text shown to students: escaped on the setup page and rendered as text in the student app, as module titles are today.
- Activities are visible to every instructor account (one library for the pilot). Per-course or per-instructor libraries are a later step.

## 7. Kent's answers to the open points (2026-12-24)

1. **Only the instructor role** creates and changes activities, as for assignments; admins do not.
2. **A retired activity stays mapped** to the assignments that use it; retiring only hides it from the setup page.
3. **Order:** check-in (WP8 part A) first, since it is small and independent; activities (part B) next. Both before the readiness protocol (target 2027-01-06), so Aliyah tests what students will use.
