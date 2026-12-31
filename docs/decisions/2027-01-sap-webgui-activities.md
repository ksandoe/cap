# Decision: the SAP activities run in the real SAP WebGUI, framed in CAP, checked by checkpoint questions

**Date:** 2026-12-31. Written by Claude for Kent. **Status: decided** (Kent, 2026-12-31). The first part is built and deployed to dev (PR 134; student v27, admin v10, 2026-12-31): the frame, the checkpoints and five placeholder activities, seeded with placeholder answers.
**Replaces, for the pilot:** the simulator activities (`2026-12-instructor-activities.md` keeps working for them, but they are no longer offered; Kent retires them on the Activities page).
**Related:** `2026-12-sap-sso-plan-b.md` (signing in), `docs/ucc-framing-request.md` (framing), `docs/pre-launch-review-list.md` row 51.

## 1. What was decided

- **All five SAP activities use the real SAP system** through UCC's WebGUI: Navigation, Sales Process, Shipping Process, Billing Process and Integrated Fulfillment. Two or three Qualtrics surveys stay as they are. The simulation is not pursued for now.
- **The WebGUI is framed in CAP, beside the steps.** UCC agreed to allow framing (Walter, 2026-12-21). The frame is placed once for the whole activity, so the student stays signed in and on the same SAP screen while moving between steps. An "Open SAP in a new tab" link is always there as the fallback.
- **The WebGUI's address is configuration.** `SAP_WEBGUI_URL` on the student function, set in the Lambda console. It is never in the repository, a recipe or chat. It must be https; anything else shows the student a "SAP is not connected yet" notice.
- **Students are told to use Chrome**, as they are for every course tool (Safari has caused problems). The activity says so in its first step and shows a warning in other browsers. They are also told not to use an Incognito window: Chrome blocks third-party cookies there, so a framed SAP sign-in may not hold.
- **Sign-in, until SSO:** the student signs in to the WebGUI each time with the SAP user and password they were given. SSO (plan B) waits on UCC. Showing each student their credentials in CAP (plan A) is not built; it needs David's review first.
- **Checking the work, until SAP can be queried:** the student answers **checkpoint questions** from what SAP shows. Sales, Shipping and Billing ask for one key value (the net value of the order, for example). Navigation is a scavenger hunt with several checkpoints along the way, each a typed value or a multiple-choice question. Integrated Fulfillment will check an uploaded Excel workbook with a highlighted row; that comes in the next pull request.

## 2. How it works

- **A checkpoint is a content block** (`type: 'checkpoint'`) in the module: a question, an answer type (number, text or multiple choice), options for multiple choice, and an optional unit. Authors add it in the module editor.
- **The right answer is never in the module.** The module is sent to the student's browser and into the AI conversation. Answers are kept in their own table, `cap-answer-keys`, one item per module: `{ moduleId, answers: { [blockId]: key } }`. Only the checkpoint route and the activity list read it, and nothing sends it to a student.
- **The student answers on the server:** `POST /session/:id/checkpoint { blockId, answer }` returns right or wrong and the attempt count, never the answer. The session keeps `checkpoints: { [blockId]: { correct, attempts, correctAt } }`, never what was typed. The event log records `CHECKPOINT_ANSWERED` with the block, right or wrong and the attempt number; never the answer.
- **Comparison.** Numbers: US and European formats, currency signs and spaces are accepted; within 0.01 counts as right unless the key sets a tolerance. A lone separator before three digits ("1,234") is read both ways, because SAP shows quantities in either format. Text: case and extra spaces are ignored; digits-only values also ignore leading zeros (SAP pads document numbers). Multiple choice: by option.
- **Once right, it stays right.** A step's Next button, and "I have completed the activity" on the last step, wait until that step's checkpoints are right. "I have completed" then passes on the server only when every checkpoint in the activity is right. An activity with no checkpoints yet passes.
- **An activity whose checkpoints lack answers is not offered.** The Activities page shows "Answers missing for checkpoints", and it is left off the Canvas setup and Assignments pages. A student already in such an activity is told "This question isn't set up yet. Tell your instructor."
- **No pool account without parameters.** A live activity used to take a CAP pool account for every student. It now takes one only when the module has per-student parameters. The placeholders have none: students sign in with the SAP user they were given.

## 3. Placeholders

Five modules and activities, seeded by `scripts/seed-demo.ts` (`db/seeds/sapPlaceholders.ts`): `sap-navigation` (three checkpoints), `sap-sales-process`, `sap-shipping-process` and `sap-billing-process` (one each), and `sap-integrated-fulfillment` (none yet). Every step's wording is a placeholder, and so are the seeded answers: they were made up so the checkpoints can be tried. The real answers are put in `cap-answer-keys` by hand (`infra/aws-setup.md`), never in this repository, which is public. The seed writes an answer key only where a module has none, so a rerun never replaces real answers.

## 4. Alternatives rejected

- **A new activity kind for real SAP.** The existing `live` kind already means "real SAP"; only its verification and pool use changed.
- **The answer in the module, checked in the browser** (as the formative knowledge check does). The module goes to the browser and the AI conversation, so the answer would be readable there.
- **One frame per step**, as the existing guided-tool block does. It reloads SAP at every step, which signs the student out.
- **Checking only that the student says they finished.** It doesn't show the work was done right, which is the point of the net value (see the SAP exercise requirements).

## 5. Not done yet

- The workbook upload for Integrated Fulfillment (next pull request). The file is read in memory and never stored; the rule for the highlighted row needs Kent.
- An admin screen for answer keys (today: by hand in DynamoDB).
- Per-student answers. Today one answer per checkpoint for everyone, as the net value is the same for every student in the Sales exercise.
- Showing credentials (plan A, needs David), SSO (plan B, needs UCC) and querying SAP (needs UCC's API).
- From UCC: confirmation that framing is allowed from the student app's address, and that SAP's cookies are `SameSite=None; Secure`, which a framed sign-in needs.
