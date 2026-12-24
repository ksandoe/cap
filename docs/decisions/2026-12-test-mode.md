# Decision (built): test courses and production rules, switched by CAP_MODE

**Date:** 2026-12-23. Written by Claude for Kent. **Status: built and deployed on the dev servers** (2026-12-23: student function `cap-demo-api` v19, admin function `cap-admin-api` v3, `CAP_MODE=test` on both, `TEST_ACTIVITY` deleted; the admin Courses section and banner checked by Kent).
**Kent's request (2026-12-23):** "the 'instructors only' guardrail could be one of several parameters toggled by a single environment variable". Aliyah and David are students in the test course but must be able to create and map activities. A test course will probably exist after the term begins, and may live on the dev or the production servers.
**Kent's answers the same day:** a server variable *plus* individual test courses; test mode switches on (1) anyone may map activities, (2) the lifecycle test activity, (3) testers can start over.
**Replaces:** the `TEST_ACTIVITY` switch (`docs/lifecycle-test-activity.md`). **Closes:** pre-launch row 48 (the A7 role guard).

## 1. What was decided

1. **`CAP_MODE`** on each function: `test` makes every course on that server a test course. Anything else, unset included, is **production**. A value that is neither `test` nor `production` is treated as production and logged at start.
2. **Test courses.** On a production server, an **admin** (admin app → Instructor → Canvas assignments → Courses) can mark a course as a test course. Only courses CAP has seen at a verified launch can be marked. Every change is logged with who made it. The mark is a row in the existing `cap-activity-bindings` table (`linkKey` = `#test|<course>`), so there is no new table.
3. **What test mode changes:**

| | Production course | Test course |
|---|---|---|
| Who may map an unmapped assignment | Canvas instructors, TAs (`membership/Instructor#…`), designers (`ContentDeveloper`) and administrators (course, institution or system), read from the launch's LTI roles claim. Everyone else sees "This assignment isn't set up yet" and gets no setup ticket. | Anyone who launches it, students included |
| Lifecycle test activity | Not offered on the setup page. A launch of it is refused, even if an assignment is mapped to it | Offered, and works |
| Start over | Refused (403) | A "Test course" banner on the landing page offers **Start over**. It removes CAP's sessions for that learner and activity (releasing any SAP account), the completion record (a survey's too) and the simulator documents. Canvas's gradebook is not touched. |

4. **When the mode is decided.** At each launch, from the course. It is signed into the session token, which the test-activity buttons and Start over check, so a change takes effect at each person's next launch. A failed read of the mark counts as **production**.

## 2. Why

- **One switch, two levels.** A dev server can be all-test with one variable. On a production server a test course can sit beside real courses without loosening the rules for them.
- **Admin only.** Marking a course loosens the rules for everyone in it, so it is a platform setting (the admin role, like accounts and the SAP pool), not an instructor setting.
- **Roles from Canvas.** The LTI roles claim is in the verified launch token, so a student cannot claim to be an instructor. Only full role URIs count (no short names such as `Instructor`).
- **Start over solves the two-tabs test** (survey check 3) and any rerun, without a second test student.

## 3. Alternatives rejected

| Alternative | Why not |
|---|---|
| A server-wide variable only | The test course may live on the production servers. One variable would then loosen the rules for real courses too. |
| A separate variable for each behaviour | Kent asked for one switch, and three switches can be left in a mixed state by mistake. |
| A list of test course IDs in an environment variable | Canvas identifiers would have to be copied by hand into the console. The admin app already lists courses by title. |
| Letting instructors (not only admins) mark test courses | It loosens the guard for the whole course, including survey retakes. |

## 4. What to check before real students (pre-launch list)

- The production function has `CAP_MODE` unset (or `production`), and `TEST_ACTIVITY` is deleted (no longer read).
- No course with real students is marked as a test course (admin app, Canvas assignments, Courses).
- Row 48 is closed by this note. The review is that a student launch in a production course gets no ticket, and `POST /lti/setup` without a ticket is refused (tested).

## 5. Deployment

**Order matters on the dev functions:**
1. **Before deploying,** set `CAP_MODE` = `test` on `cap-demo-api` **and** `cap-admin-api` in the console. The admin function reads it too: without it the Courses section labels every course "Production rules" and shows no test-mode banner, although the student function treats them as test courses. Without it, the new code applies production rules: Aliyah and David (students in the test course) could no longer map assignments, and the lifecycle test would stop. Old code ignores the variable, so setting it first is safe.
2. Deploy both functions. No new table.
3. Delete `TEST_ACTIVITY` from `cap-demo-api` (no longer read).
4. **On future production functions:** leave `CAP_MODE` unset on both, and mark only the test course in the admin app.

## 6. Tests

`testMode.test.ts` (18 tests) covers:
- the variable's values;
- each staff role and each non-staff case;
- the "not set up yet" page, with no ticket;
- the lifecycle test hidden and refused in production, including through a production ticket;
- marking (admin only, seen courses only, logged by reference);
- the mark's effect on mapping, the lifecycle test, the token, the landing status and a resumed session;
- unmarking;
- a failed read counting as production;
- `CAP_MODE=test`;
- Start over: refused in production; reruns a survey with a second grade post; clears simulator documents and sessions; releases a SAP account.

Every guard was broken on purpose 23 times, and a test failed every time.
