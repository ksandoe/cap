# Readiness test protocol (Aliyah)

**For:** Aliyah, who runs it. Kent is the instructor, and the second student (Canvas's Test Student). **Written:** 2026-12-28, revised 2026-12-31 (Claude, for Kent). **Run on:** the dev Canvas and the dev CAP functions, 2027-01-02 to 01-05.

**What this is for.** Mir's team will decide whether CAP may go into production Canvas. This protocol produces evidence that CAP works as a student and an instructor will use it in Canvas: a written, step-by-step record of every test, run against one fixed version. Aliyah knows the system as one of its developers, so the rules below keep the run to what a student or instructor would see. It covers the student app only: no staff app, consent survey or accessibility tests (`README.md`). Write down what you see, not what you expect to see. A failed test, written up clearly, is useful evidence too.

**It runs on its own.** Nothing here waits on David's security review, and David takes no part in it: you work only with Kent. Send questions and results to Kent.

## 1. Before you start

**Accounts**

| Who | Canvas role in the dev course |
|---|---|
| Kent | Teacher: does every step marked **Instructor** |
| Aliyah | Student (main tester) |
| Canvas Test Student ("Student View") | Student: the second student, run by Kent |

**Assignments Kent creates before the run** (Submission Type: External Tool, CAP), all unpublished until the run starts:

| Name in this protocol | Purpose |
|---|---|
| **A-module** | Mapped to the Sales Process activity (a published module with check-in questions) |
| **A-new** | Left unmapped, for the setup tests |
| **A-new-2** | Left unmapped, for the "one assignment per activity" test |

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

**Two configurations.** Most gating tests run under **production rules**, because that's what Mir approves. Before §3, Kent removes `CAP_MODE` from both dev functions in the Lambda console (edit, not the command line) and checks that the dev course isn't marked as a test course in the staff app. After §5, Kent puts `CAP_MODE=test` back, so §6 can use Start over. Tests marked **[test mode]** run before or after that window.

## 2. How to record results

Make your own copy of this file on your computer (name it `run-YYYY-MM-DD`) and fill in the **Result** column of each table. **Never commit results or screenshots to the repository:** it is public. Send them to Kent directly. At the top, record the student and admin function versions Kent gives you.

- **Pass**: everything in "Expected" happened.
- **Fail**: anything differed. Write what you did, what you saw, and the time (to the minute), so Kent can find it in the logs.
- **Blocked**: couldn't be run (say why).
- **N/A**: doesn't apply (say why).

Evidence: a screenshot for every **Fail**, and for each test marked 📷. Keep screenshots with your copy, with the test ID in the name (`4.6-gradebook.png`). **Crop or blur** anything that shows a Canvas address, an ID, a token or a code. Your name and Kent's are fine. Test Student is fine.

**G** = gating: it must pass, or the failure must be explained to Mir. **I** = informational: we report it either way.

## 3. Setting up assignments (production rules)

Aliyah is a student, and under production rules only instructors may map, so Kent does the Instructor steps. Run §3 together, in this order: Kent 3.1 and 3.2 (map **A-new**), Aliyah 3.3 (**A-new-2** as a student), Kent 3.4 (try to map **A-new-2**). 3.5 can be done any time.

| ID | G/I | Who | Steps | Expected | Result |
|---|---|---|---|---|---|
| 3.1 📷 | G | Instructor | Open **A-new**. | A setup page lists only ready activities, with their titles and descriptions. | |
| 3.2 | G | Instructor | Choose an activity on **A-new** and save. Open A-new again. | It goes straight to the activity's status page; no setup page. | |
| 3.3 📷 | G | Aliyah (student) | Open **A-new-2** as a student. | "Not set up yet". No list of activities, no way to choose. | |
| 3.4 | G | Instructor | Open **A-new-2** and choose the **same** activity as A-new. | Refused: that activity is already used by another assignment in this course. | |
| 3.5 | I | Instructor | Leave a setup page open for more than 30 minutes, then save. | "This setup page has expired"; reopening the assignment gives a fresh one. | |

## 4. A student completes a module activity (production rules)

| ID | G/I | Who | Steps | Expected | Result |
|---|---|---|---|---|---|
| 4.1 📷 | G | Aliyah | Open **A-module** in Canvas. | The Canvas frame shows the activity title, "Not started", and a button that opens a new tab. | |
| 4.2 | G | Aliyah | Press the button. | The activity opens in a new tab, signed in, with no second login. | |
| 4.3 | G | Aliyah | Answer the check-in questions and start the activity. Close the tab halfway. Reopen A-module from Canvas. | The frame shows "In progress"; the button returns you to where you stopped. | |
| 4.4 | G | Kent (Test Student) | While Aliyah's attempt is in progress, Kent opens Student View and does 4.1 and 4.2 as Test Student. | Test Student starts at the beginning and sees nothing of Aliyah's work. | |
| 4.5 📷 | G | Aliyah | Finish the activity: the net value question (1000, above), then the conversation to the end. Go back to the Canvas tab. | Within a few seconds the frame shows "Completed", without reloading. | |
| 4.6 📷 | G | Kent | Open the Canvas gradebook. | Aliyah has the expected score for A-module (a real student enrolment, not Test Student). | |
| 4.7 | G | Aliyah | Reopen A-module. | The frame shows "Completed". Retakes are allowed (Kent, 2026-12-30): record whether a retake is offered, and what it does. | |
| 4.8 | G | Kent | If a retake is allowed, Aliyah completes it again. Check the gradebook. | One score for A-module, overwritten, not a second entry. | |
| 4.9 | I | Aliyah | Note how long the whole activity took, and anything confusing. | (Notes only.) | |

## 5. Access and misuse a tester can try (production rules)

| ID | G/I | Who | Steps | Expected | Result |
|---|---|---|---|---|---|
| 5.1 | G | Aliyah | Copy the address of the activity tab (4.2). Paste it into a different browser that is not signed in to Canvas. | "This link has expired or was already used. Please open the activity from Canvas again." The address carries a one-time code that has already been used, never the session token. | |
| 5.2 | I | Aliyah | Open CAP's student address directly, not from Canvas. | **On dev, a simulated Canvas course with test students appears.** That is the developer test harness, on in dev by design (pre-launch row 52). Record that you saw it, and don't use it. The production check is 7.5. | |
| 5.3 | G | Aliyah | Open the local test page `docs/readiness/frame-test.html` in a browser, straight from your computer, and follow its steps. It tries to show CAP inside a page that isn't Canvas. | CAP does not appear inside that page. It still appears inside Canvas (4.1). | |

## 6. Browsers and devices

Repeat 4.1, 4.2 and 4.5 in each browser, starting each time from an activity not yet completed: a retake from the summary page, or Start over in test mode. A second assignment can't be mapped to the same activity (3.4). Record one row per browser.

| ID | G/I | Browser | Result | Notes |
|---|---|---|---|---|
| 6.1 | G | Chrome or Edge, Windows | | |
| 6.2 | G | Firefox | | |
| 6.3 | G | Safari, macOS (blocks third-party storage by default, the hardest case for a framed tool) | | |
| 6.4 | I | Chrome with third-party cookies blocked | | |
| 6.5 | I | Canvas Student app on a phone: does the assignment open, and does the activity work or say to use a computer? | | |

## 7. Production smoke test (after Mir approves)

Run in the sandbox course on production Canvas that Mir provides, after Kent has finished the production checklist in `security-review.md` §5. Real students are not enrolled there.

| ID | Steps | Expected | Result |
|---|---|---|---|
| 7.1 | Kent creates and maps one module assignment. | 3.1 and 3.2 pass. | |
| 7.2 | Aliyah, as a student, opens an unmapped assignment. | "Not set up yet" (production rules are on). | |
| 7.3 | Aliyah completes the module assignment. | 4.1 to 4.6 pass; the grade arrives in the production gradebook. | |
| 7.4 | Aliyah looks at the assignment's frame and the activity tab. | No test-mode banner, and no Start over button (production rules are on). | |
| 7.5 | Aliyah opens the production CAP address by itself, not from Canvas. | A short page saying activities open from the Canvas course. No simulated course, no test students, no list of modules (`security-review.md` 5.12). | |

## 8. When something fails

Stop that test, record it, and carry on with the others unless the failure blocks them. Send Kent your copy of the results, with the screenshots, when the run is done (or the same day, for a gating failure). Kent brings failures to Claude for fixing. Fixed tests are re-run and recorded as a second row with the new date, not by overwriting the first result.
