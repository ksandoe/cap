# Readiness test protocol (Aliyah)

**For:** Aliyah, who runs all of it, in test mode. Kent only creates the empty Canvas assignments and does one short Test Student check (4.4). **Written:** 2026-12-28, revised 2026-12-31 (Claude, for Kent). **Run on:** the dev Canvas and the dev CAP functions, 2027-01-02 to 01-05.

**What this is for.** Mir's team will decide whether CAP may go into production Canvas. This protocol produces evidence that CAP works as students and instructors will use it in Canvas: a written, step-by-step record of every test, run against one fixed version. Aliyah knows the system as one of its developers, so the rules below keep the run to what a student or instructor would see. It covers the student app only: no staff app, consent survey or accessibility tests (`README.md`). Write down what you see, not what you expect to see. A failed test, written up clearly, is useful evidence too.

**It runs on its own.** Nothing here waits on David's security review, and David takes no part in it. Nothing waits on Kent either, once the assignments exist: you set them up yourself (§3). Send questions and results to Kent.

## 1. Before you start

**Accounts**

| Who | Canvas role in the dev course |
|---|---|
| Aliyah | Student. Runs every test here, including the setup steps an instructor would normally do (test mode, below) |
| Kent | Teacher. Creates the assignments before the run (only teachers can create them in Canvas) |
| Canvas Test Student ("Student View") | Student: the second student for 4.4. Only a teacher can open Student View, so Kent does that one step |

**Assignments Kent creates before the run** (Submission Type: External Tool, CAP; points: 1; grade posting policy **automatic**, so Aliyah sees her score), published and **not set up** (no activity chosen). Aliyah sets them up in §3.

| Name in this protocol | Purpose |
|---|---|
| **A-module** | Set up by Aliyah in 3.2 for the Sales Process activity; used for §4 |
| **A-new** | Set up by Aliyah in 3.3, for the "one assignment per activity" test |
| **A-spare** | Optional, for 3.4 (setup page expiry) |

**Kent, before the run** (about 15 minutes, then nothing until 4.4):
1. Create and publish the assignments above, not set up.
2. In the staff app's **Assignments** page, clear any assignment in the dev course that earlier testing set up, so every activity is free to choose. Otherwise 3.1 to 3.3 meet "already used".
3. Check that `CAP_MODE=test` is still set on both dev functions (it is now; nothing to change), and send Aliyah the student and admin function versions.

**The activities are placeholders for SAP.** The SAP activities run real SAP in a frame beside the steps, but SAP isn't connected to CAP yet. The frame on the right is **blank, and that is expected**. It isn't part of this test, so don't use "Open SAP in a new tab". Each activity asks for a value you would normally read in SAP; type the placeholder answer below. A wrong answer says "Not quite" and lets you try again, which is fine to try once.

| Activity | Question | Answer to type |
|---|---|---|
| Sales Process (A-module) | Net value of your sales order | **1000** |
| Shipping Process | Total weight of your delivery | **100** |
| Billing Process | Net value of your billing document | **1000** |
| SAP Navigation (three questions) | Top-level folder with the sales transactions; screen title VA03 opens; code that displays a sales order | **Logistics**; **Display Sales Order: Initial Screen**; **VA03** |
| Integrated Fulfillment | No question yet | (none: press "I have completed the activity") |

**Browsers.** Chrome or Edge on Windows for the main run. Firefox, and Safari on a Mac, for §6. Use a fresh private window for each account, so sign-ins don't mix.

**Test as a user, not as a developer.**
- Use only what a student or instructor has: Canvas and the CAP pages it opens. No staff app, logs, database or code to get a step through, unless the test says so.
- **No deploys to the dev functions during the run**, even a fix. Kent records the student and admin function versions at the start; a bug is recorded, fixed afterwards, and its test re-run (§8).
- Write down what you see, not what you know the code should do.

**Test mode.** The dev functions run in **test mode** (`CAP_MODE=test`) for the whole run. Test mode differs from production in three ways, and only these: a student may set up an assignment (in production only instructors can), the setup page also lists a lifecycle test activity, and the activity shows a test banner with a Start over button. Launch, sign-in, progress, grades and access work exactly as in production. Don't choose the lifecycle test activity. The production rules (students can't set up assignments; no banner or Start over) are tested later, in a sandbox course on production Canvas (§7).

## 2. How to record results

Make your own copy of this file on your computer (name it `run-YYYY-MM-DD`) and fill in the **Result** column of each table. **Never commit results or screenshots to the repository:** it is public. Send them to Kent directly. At the top, record the student and admin function versions Kent gives you.

- **Pass**: everything in "Expected" happened.
- **Fail**: anything differed. Write what you did, what you saw, and the time (to the minute), so Kent can find it in the logs.
- **Blocked**: couldn't be run (say why).
- **N/A**: doesn't apply (say why).

Evidence: a screenshot for every **Fail**, and for each test marked 📷. Keep screenshots with your copy, with the test ID in the name (`4.6-gradebook.png`). **Crop or blur** anything that shows a Canvas address, an ID, a token or a code. Your name and Kent's are fine. Test Student is fine.

**G** = gating: it must pass, or the failure must be explained to Mir. **I** = informational: we report it either way.

## 3. Setting up assignments (test mode)

In production, an instructor does these steps; in test mode you do them as a student. Choosing activities is what's being tested here, not who may choose (that's §7).

| ID | G/I | Who | Steps | Expected | Result |
|---|---|---|---|---|---|
| 3.1 📷 | G | Aliyah | Open **A-module**. | A setup page lists the ready activities, with their titles and descriptions: Sales Process, Shipping Process, Billing Process, SAP Navigation, Integrated Fulfillment, and the lifecycle test. | |
| 3.2 | G | Aliyah | Choose **Sales Process** on A-module and save. Open A-module again. | It goes straight to the activity's status page ("Not started"); no setup page. | |
| 3.3 📷 | G | Aliyah | Open **A-new** and choose **Sales Process** again. Then choose **Shipping Process** instead. | Sales Process is refused, or shown as already used by "A-module" in this course. Shipping Process is accepted. | |
| 3.4 | I | Aliyah | Open **A-spare**, leave its setup page open for more than 30 minutes, then save. | "This setup page has expired"; reopening the assignment gives a fresh one. N/A if there's no A-spare. | |

## 4. A student completes a module activity

| ID | G/I | Who | Steps | Expected | Result |
|---|---|---|---|---|---|
| 4.1 📷 | G | Aliyah | Open **A-module** in Canvas. | The Canvas frame shows the activity title, "Not started", and a button that opens a new tab. | |
| 4.2 | G | Aliyah | Press the button. | The activity opens in a new tab, signed in, with no second login. | |
| 4.3 | G | Aliyah | Answer the check-in questions and start the activity. Close the tab halfway. Reopen A-module from Canvas. | The frame shows "In progress"; the button returns you to where you stopped. | |
| 4.4 | G | Kent (Test Student) | Any time after 4.3, Kent opens Student View and does 4.1 and 4.2 as Test Student. Aliyah doesn't need to be there. | Test Student starts at the beginning and sees nothing of Aliyah's work. | |
| 4.5 📷 | G | Aliyah | Finish the activity: the net value question (1000, above), then the conversation to the end. Go back to the Canvas tab. | Within a few seconds the frame shows "Completed", without reloading. | |
| 4.6 📷 | G | Aliyah | Open **Grades** in the Canvas course. | Full points for A-module. | |
| 4.7 | G | Aliyah | Reopen A-module. | The frame shows "Completed". Retakes are allowed (Kent, 2026-12-30): record whether a retake is offered, and what it does. | |
| 4.8 | G | Aliyah | If a retake is offered, complete it again, then open **Grades**. | One score for A-module, overwritten, not a second entry. | |
| 4.9 | I | Aliyah | Note how long the whole activity took, and anything confusing. | (Notes only.) | |

## 5. Access and misuse a tester can try

| ID | G/I | Who | Steps | Expected | Result |
|---|---|---|---|---|---|
| 5.1 | G | Aliyah | Copy the address of the activity tab (4.2). Paste it into a different browser that is not signed in to Canvas. | "This link has expired or was already used. Please open the activity from Canvas again." The address carries a one-time code that has already been used, never the session token. | |
| 5.2 | I | Aliyah | Open CAP's student address directly, not from Canvas. | **On dev, a simulated Canvas course with test students appears.** That is the developer test harness, on in dev by design (pre-launch row 52). Record that you saw it, and don't use it. The production check is 7.6. | |
| 5.3 | G | Aliyah | Open the local test page `docs/readiness/frame-test.html` in a browser, straight from your computer, and follow its steps. It tries to show CAP inside a page that isn't Canvas. | CAP does not appear inside that page. It still appears inside Canvas (4.1). | |

## 6. Browsers and devices

Repeat 4.1, 4.2 and 4.5 in each browser, starting each time from an activity not yet completed: a retake from the summary page, or Start over in test mode. A second assignment can't be set up for the same activity (3.3). Record one row per browser.

| ID | G/I | Browser | Result | Notes |
|---|---|---|---|---|
| 6.1 | G | Chrome or Edge, Windows | | |
| 6.2 | G | Firefox | | |
| 6.3 | G | Safari, macOS (blocks third-party storage by default, the hardest case for a framed tool) | | |
| 6.4 | I | Chrome with third-party cookies blocked | | |
| 6.5 | I | Canvas Student app on a phone: does the assignment open, and does the activity work or say to use a computer? | | |

## 7. Production rules and smoke test (production Canvas)

Run in the sandbox course on production Canvas that Mir provides, after Kent has finished the production checklist in `security-review.md` §5. Real students are not enrolled there. This is where the production rules that test mode relaxes are tested: only instructors may set up an assignment, and there's no test banner or Start over. Kent creates two assignments, both not set up.

| ID | Who | Steps | Expected | Result |
|---|---|---|---|---|
| 7.1 📷 | Aliyah | As a student, open the first assignment before Kent has set it up. | "Not set up yet". No list of activities, no way to choose. | |
| 7.2 | Kent | Open the first assignment and set it up for one activity. Open it again. | The setup page lists only ready activities, with no lifecycle test; reopening goes straight to the status page. | |
| 7.3 | Kent | Open the second assignment and choose the same activity. | Refused: already used by another assignment in this course. | |
| 7.4 | Aliyah | Complete the first assignment. | 4.1 to 4.6 pass; the grade arrives in the production gradebook. | |
| 7.5 | Aliyah | Look at the assignment's frame and the activity tab. | No test-mode banner, and no Start over button. | |
| 7.6 | Aliyah | Open the production CAP address by itself, not from Canvas. | A short page saying activities open from the Canvas course. No simulated course, no test students, no list of modules (`security-review.md` 5.12). | |

## 8. When something fails

Stop that test, record it, and carry on with the others unless the failure blocks them. Send Kent your copy of the results, with the screenshots, when the run is done (or the same day, for a gating failure). Kent brings failures to Claude for fixing. Fixed tests are re-run and recorded as a second row with the new date, not by overwriting the first result.
