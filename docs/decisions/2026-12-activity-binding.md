# Decision (deployed): each Canvas assignment opens the activity chosen at its first launch (A7)

**Date:** 2026-12-22. Written by Claude for Kent. **Status: built and deployed 2026-12-22** (student function v17, admin function v1; Kent tested three assignments in the dev course the same day).
**Model:** Kent's (2026-12-22): "if upon launch, the resource id is not found … the instructor picks the activity from a list … this choice then maps the resource id to the activity such that further launches skip the mapping step; each activity can only be mapped to one resource id." Kent's answers the same day: an activity is unique **within each course**; **anyone may pick for now**, the guard comes later.
**Design input:** Aliyah's A7 design note (PR 96, section 10 of `docs/decisions/2026-11-launch-and-grade-return.md`); differences in §5.
**Why now:** the consent survey (`docs/decisions/2026-12-survey-launch.md`) runs in week 1 next to other CAP assignments, and one `LTI_DEFAULT_ACTIVITY_ID` cannot serve both. Mir confirmed on 2026-12-22 that separate placements get separate resource link IDs, and Kent set up three test assignments in the dev course (lifecycle test, sales simulation, survey).

## 1. How a launch picks its activity

After the launch is verified (A1), in this order:

1. a custom parameter `activity_id` (or `module_id`), if Canvas ever sends one;
2. the assignment's **mapping** in `cap-activity-bindings`;
3. none: the **setup page** (§3).

`LTI_DEFAULT_ACTIVITY_ID` is **no longer read**; Kent can delete it from the function. If reading the mapping fails, the launch fails (500); it never shows the setup page for an assignment that may already be mapped.

## 2. The table

`cap-activity-bindings`: partition key `platformKey` = `iss|deployment_id`, sort key `linkKey` = `context_id|resource_link_id`, each part URI-encoded, so a `|` inside an identifier cannot make two keys collide and no key from a launch starts with `#`. Two kinds of row:

- **Assignment rows**: the course and assignment titles Canvas sent (control characters removed, at most 200 characters), when it was first and last launched unmapped, and once mapped, the activity, when and by whom. No learner data. Written the first time a verified launch arrives unmapped; mapped assignments are not written to at launch.
- **Lock rows**, `linkKey` = `#activity|<course>|<activity>`, holding the assignment that uses that activity in that course. Mapping writes the assignment and its lock in **one transaction**; the lock's condition refuses a second holder. So "one assignment per activity in a course" holds even when two people choose at once (tested against a fake DynamoDB client and in the local store). Moving an assignment to another activity frees its old lock in the same transaction; unsetting frees it too. Lists never show lock rows.

Another course (another `context_id`) may use the same activity: each section or term has its own.

## 3. The setup page

An unmapped assignment shows, inside the Canvas frame: "Set up this assignment … Choose one", a list of the ready activities, and **Save**. Since WP8 part B (2026-12-24) the list is the activities instructors create on **Instructor → Activities**, not every published module: retired activities, and activities whose module has no check-in questions, are not offered, though assignments already mapped to them keep launching (`docs/decisions/2026-12-instructor-activities.md` §4). The admin Assignments page offers the same list. Activities already used by another assignment in the same course are shown greyed out with "already used by "<assignment>" in this course". After saving: "Done. This assignment now opens <activity>. Open the assignment from Canvas again (or reload the Canvas page) to start it." Later launches go straight to the activity.

- The page carries a **setup ticket**: a 30-minute token signed with a key derived from `SESSION_JWT_SECRET` for this purpose only, naming the placement and the titles. It holds no subject or anything about the person. `POST /lti/setup` refuses a missing, altered, expired or wrong-purpose ticket ("This setup page has expired. Open the assignment from Canvas again").
- Only a published activity can be chosen. If someone else mapped the assignment meanwhile, the page says it is already set up and changes nothing. If another assignment in the course took the activity meanwhile, the picker returns with that message.
- Titles from Canvas are HTML-escaped on the page (tested with a script tag).
- Each choice is logged (`ACTIVITY_BINDING_CHANGED`: placement reference, from, to, `canvas-setup`); showing the page logs `LTI_LINK_SETUP_SHOWN` with the placement reference only.
- **Who may choose** (built 2026-12-23, `docs/decisions/2026-12-test-mode.md`): in production only Canvas instructors, TAs, designers and administrators (the launch's LTI roles claim); a student sees "not set up yet" and gets no ticket. In a **test course** (`CAP_MODE=test`, or a course an admin marks) anyone may, so testers enrolled as students can map assignments. Until then anyone could choose (pre-launch list row 48).

## 4. Changing a mapping in the admin app

**Instructor → Canvas assignments** lists every assignment CAP has seen, newest first, with course, assignment title, the activity it opens and when it was last launched. Staff with the instructor role can:

- change the activity: moving to a different one asks for confirmation, because students who started the old one start the new one afresh (their records stay under the old activity); an activity another assignment in the course uses is refused ("Unset it there first");
- unset it: the next launch shows the setup page again.

Only assignments already seen, and only published activities. Each change is logged with who made it.

So the routine each term (course copies bring new resource link IDs, Kent 2026-12-16): create or copy the assignments in Canvas, open each once as the instructor, choose its activity, done.

## 5. Differences from the design note (PR 96)

| Design note | Built | Why |
|---|---|---|
| Staff bind placements in the admin app | The first launch asks; the admin app only corrects | Kent's model (2026-12-22): no separate step at term start. |
| No uniqueness rule | One assignment per activity per course, enforced by lock rows | Kent (2026-12-22). Two assignments opening one activity would split one activity's records across two gradebook columns. |
| `LTI_DEFAULT_ACTIVITY_ID` removed | Removed | The setup page replaces it. |
| Unbound launch shows "not set up yet" | Staff see the setup page; students see "not set up yet" (2026-12-23), except in a test course | Kent's model, then the role guard. |
| Re-bind warns when completion records exist for the old activity | Re-binding to a different activity always asks for confirmation | Simpler and errs on the safe side; counting completions needs a scan. |

## 6. Deployment

1. Create `cap-activity-bindings` (partition key `platformKey` string, sort key `linkKey` string, on demand, no time to live). Both function roles already cover `cap-*` tables.
2. Deploy the student and admin functions.
3. Open each of the three dev assignments as the instructor. Each shows the setup page: lifecycle test assignment → the lifecycle test activity (`lifecycle-test`), sales assignment → the sales process simulation (`sim-sales-process`). Leave the survey assignment unset until the survey activity exists (work package 7, S2 to S5).
4. Open each again and confirm each opens its own activity.
5. Optional: delete `LTI_DEFAULT_ACTIVITY_ID` from the student function (no longer read).

## 7. Tests

- `activityBinding.test.ts` (28): the setup page instead of a default; recording once with titles; title escaping; choosing maps it and later launches skip the page; two assignments, two activities; an activity used in the course refused even when the page is bypassed; another course may use it; invalid choice; an already-mapped assignment unchanged; custom parameter winning; ticket required, unaltered, unexpired, right key and purpose; admin list without locks, `ACTIVITY_IN_USE`, confirmation before a move, a move and an unset freeing the old activity; sign-in required; a failed read refusing; a failed "seen" write still showing the page; no identifiers or titles in logs; a race between two choices; key encoding; title cleaning.
- `bindingDbDynamo.test.ts` (7): the DynamoDB conditions and transactions.
- 24 deliberate breaks of these guards were each caught.
