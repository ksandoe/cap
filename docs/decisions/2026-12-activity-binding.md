# Decision (built): each Canvas assignment opens the activity staff bind it to (A7)

**Date:** 2026-12-22. Written by Claude for Kent. **Status: built, not deployed.**
**Design:** Aliyah's A7 design note (PR 96, section 10 of `docs/decisions/2026-11-launch-and-grade-return.md`), built here with the differences in §4.
**Why now:** the consent survey (`docs/decisions/2026-12-survey-launch.md`) runs in week 1 next to other CAP assignments, and one `LTI_DEFAULT_ACTIVITY_ID` cannot serve both. Mir confirmed on 2026-12-22 that separate placements get separate resource link IDs, and Kent set up three test assignments in the dev course (lifecycle test, sales simulation, survey).

## 1. How a launch picks its activity

After the launch is verified (A1), in this order:

1. a custom parameter `activity_id` (or `module_id`), if Canvas ever sends one;
2. the placement's **binding** in `cap-activity-bindings`;
3. `LTI_DEFAULT_ACTIVITY_ID`, **transitional only**;
4. none: the student sees "This assignment is not connected to an activity yet. Please tell your instructor, and give them this reference: XXXXXXXX" (HTTP 409), and the log has `LTI_LAUNCH_FAILED` with reason `UNBOUND_LINK`, the reference and a placement reference.

If reading the binding fails, the launch fails (500); it never falls back to the default, because that would open the wrong activity.

## 2. The binding table

`cap-activity-bindings`: partition key `platformKey` = `iss|deployment_id`, sort key `linkKey` = `context_id|resource_link_id`, each part URI-encoded so a `|` inside an identifier cannot make two keys collide. A row holds the course and assignment titles Canvas sent (control characters removed, at most 200 characters), when it was first and last launched without a binding, and, once bound, the activity, when and by whom. No learner data.

A row is created the first time a **verified** launch arrives from a placement with no binding. Bound placements are not written to at launch.

## 3. Binding in the admin app

**Instructor → Canvas assignments** lists every placement CAP has seen, newest first, with course, assignment title, the activity it opens and when it was last launched; unbound ones are marked "Not set up". Staff choose an activity and save. Rules:

- Only placements already seen can be bound, and only to a published activity.
- Moving a placement to a different activity asks for confirmation, because students who started the old one start the new one afresh (their records stay under the old activity).
- "Unset" returns a placement to unbound.
- Each change is logged (`ACTIVITY_BINDING_CHANGED`: placement reference, from, to, who).
- Instructor role only (`adminRoles.test.ts`).

So the routine is: create the assignment in Canvas, launch it once (as yourself or the Test Student), bind it in the admin app, launch again. Each semester's course copy brings new resource link IDs, so this is repeated per term (Kent, 2026-12-16).

## 4. Differences from the design note (PR 96)

| Design note | Built | Why |
|---|---|---|
| The "seen placements" list deferred until A1 | Built now | A1 is deployed (2026-12-21), so rows come only from verified launches. Without the list, staff would need the resource link ID, which Canvas does not show. |
| `LTI_DEFAULT_ACTIVITY_ID` removed entirely | Kept as a transitional fallback | The dev function's existing assignment keeps working until it is bound. Remove the setting before real students (pre-launch list §5 item 5); then unbound placements are refused. |
| Re-bind warns when completion records exist for the old activity | Re-bind to a different activity always asks for confirmation | Simpler and errs on the safe side; counting completions needs a scan. |

## 5. Deployment

1. Create `cap-activity-bindings` (partition key `platformKey` string, sort key `linkKey` string, on demand, no time to live). Both function roles already cover `cap-*` tables.
2. Deploy the student and admin functions.
3. Launch each of the three dev assignments once; they open the current default and appear in the admin app.
4. Bind them: lifecycle test → `lifecycle-test`, sales assignment → `sim-sales-process`, survey assignment → nothing yet (the survey activity is work package 7, S2 to S5).
5. Launch each again and confirm each opens its own activity. Then, when ready, remove `LTI_DEFAULT_ACTIVITY_ID` so the survey assignment shows "not set up yet" until the survey exists.

## 6. Tests

`activityBinding.test.ts` (19 tests): unbound refused or sent to the default and recorded once with titles; two placements opening two activities; binding beating the default; course and deployment both part of the key; custom parameter winning; the admin list; unknown activity, unseen placement and malformed keys refused; confirmation before a move; unbinding; sign-in required; a failed read refusing instead of falling back; a failed "seen" write not breaking the launch; no identifiers or titles in logs; key encoding; title cleaning. Twelve deliberate breaks of these guards were each caught.
