# Decision (S1–S5 built): the consent survey launches from Canvas through CAP, and Qualtrics reports completion server to server

**Date:** 2026-12-21. Written by Claude for Kent. **Status: S1–S5 built and deployed on dev 2026-12-22 (§10; student v18, admin v2); S7 end-to-end test passed 2026-12-23 except the two-tab check; S6 and S8 proposed.** The decisions in §2 are Kent's (2026-12-20/21); the flow in §3 is the design Kent asked to have written up on 2026-12-21. Not yet reviewed by David or Arash. **Updated 2026-12-21:** one counted response per student (§5a), at Kent's request: two responses could hold contradictory consent answers.
**Builds on:** `docs/decisions/2026-11-launch-and-grade-return.md` (landing page, completion record, grade return), `docs/decisions/2026-12-launch-verification.md` (A1, A2), the A7 design note (activity chosen by resource link; PR 96, open).
**Work package:** `docs/work-packages/wp7-survey-launch.md`.

## 1. What it is for

In week 1 of the term, students complete a Qualtrics survey that begins with the research informed-consent form. Whether a student consents decides, at the end of the term, whether their CAP transcripts may be used for research. The first CAP activity is in week 6 or 7.

Students should meet the survey the same way they meet a CAP activity: a Canvas assignment opens a framed page, a button opens the survey in a new tab, and the framed page shows when it is done. The assignment is graded for **completion only**.

## 2. Decided (Kent, 2026-12-20/21)

1. **Qualtrics receives the learner key**, the same opaque key CAP already uses (an HMAC of the launch's `iss` and `sub`). Not the raw `sub`, and no separate research ID.
2. **CAP keeps no consent table and never receives the consent answer.** Qualtrics holds consent. Only David and Arash have access to the responses.
3. **The grade is for completion, never for consent.** Declining earns the same grade as consenting.
4. **CAP keeps every student's transcripts during the term.** Instructors on the team have no access to research data until grades are submitted.
5. **After grades are submitted, a one-time job run by a researcher keeps only consenting students' data.** It takes the list of consenting learner keys exported from Qualtrics, deletes everything CAP holds for anyone not on the list, reports counts, and does not store the list.
6. **Completion reaches CAP through a Qualtrics Web Service step,** server to server, with a shared secret. Chico State's Qualtrics account allows Web Service steps (Kent checked). The step reports that the survey was completed and nothing else.

## 3. The flow

1. **Canvas to the framed landing page.** The assignment launches CAP. CAP verifies the launch (A1), finds the activity from the resource link (A7), and shows the existing landing page in the Canvas frame. For a survey the button reads "Start the survey" and the status reads "Not started". Once the survey is complete the page says "Completed" and shows no button (§5a).
2. **The button opens a new tab** at CAP's `/survey/start`. CAP issues a random, single-purpose **survey ticket** for this learner and activity, stores a hash of it, and redirects the tab to the activity's Qualtrics survey with only the ticket in the address: `<survey address>?ct=<ticket>`.
3. **Qualtrics resolves the ticket.** The first element of the survey flow is a Web Service call, `POST /survey/resolve` with `{ "ct": "<ticket>" }` and the shared secret in a header. CAP answers `{ "status": "ok", "learnerKey": "lk-…" }`, and Qualtrics stores the key as embedded data. If this learner has already completed the survey, CAP answers `{ "status": "already_completed" }` with no key, and Qualtrics ends at once with "You have already completed this survey", before the consent question.
4. **The student completes the survey.** Both consent branches lead to the same final step.
5. **Qualtrics reports completion.** The last element before End of Survey is a second Web Service call, `POST /survey/complete` with the ticket and the secret. CAP records the completion through the existing completion record and posts 1.0 to Canvas through the existing grade client. **The first completion for a learner wins:** it answers `{ "status": "recorded" }`; a completion from any other ticket answers `{ "status": "duplicate" }` and posts nothing; the same ticket calling again gets the same answer as before. Qualtrics saves the answer on the response as embedded data `capStatus`.
6. **Qualtrics sends the student to `/survey/done`**, a static page: "You're done. You can close this tab and return to Canvas." It tries to close itself. The framed landing page in Canvas notices the completion and shows "Completed".

## 4. Why the learner key goes server to server, not in the address

The simpler design puts the learner key in the survey address. A student can edit an address, and Qualtrics would then record their consent answer under **someone else's** key, so the end-of-term job (§2.5) would keep or delete the wrong person's transcripts. With a ticket, the learner key never passes through the browser, the ticket cannot be guessed, and editing the address only produces a ticket CAP refuses. The cost is one extra Web Service element in the Qualtrics flow.

## 5. Security and privacy

- **Shared secret.** `SURVEY_SERVICE_SECRET` in `cap/prod/app`, sent by Qualtrics in a header, compared in constant time. Anyone who can edit the survey in Qualtrics can see it, so survey edit rights should stay with the research team. Rotating it means changing both places at once.
- **Tickets.** 32 random bytes, stored only as a hash with the learner key, activity ID and session, with a time-to-live (about 30 days, §8). The student sees the ticket in the address and Qualtrics stores it, but resolve and complete also need the secret, so a ticket alone is worth nothing. Opening the landing page again issues a fresh ticket.
- **The hand-off to the new tab** uses the same session token in the address as the existing activity (row 3 of the pre-launch list, A3). When A3 replaces it, the survey button changes with it.
- **What Qualtrics holds:** the learner key, the ticket (as embedded data) and the responses, including consent. No name, email or Canvas identifier from CAP. The survey should have **Anonymize responses** on, so Qualtrics does not record IP address or location.
- **Logs** carry a short reference (a hash prefix), never the ticket or the learner key, the same as grade-retry logs.
- **Rate limits.** As built (§10): resolve and complete slow down callers that send a wrong secret, but never refuse the right one; start needs the student's session token.
- **The survey address** is checked when an author saves it: `https`, and a host on a configured allowlist (Chico State's Qualtrics host), so a compromised author account cannot turn `/survey/start` into a redirect to any site.
- **CAP never learns the consent answer,** and the resolve and complete calls carry nothing but the ticket.

## 5a. One counted response per student

Two finished responses from one student could hold contradictory consent answers, so the design allows exactly one **counted** response per learner key and survey.

| Where | Rule |
|---|---|
| Landing page | After completion: "Completed", no button. |
| `/survey/start` | Refuses to issue a ticket if the learner has completed this survey. |
| `/survey/resolve` | For a learner who has completed: `already_completed`, no learner key. Qualtrics ends before the consent question. This catches a tab left open from earlier. |
| `/survey/complete` | First completion wins, by a conditional write, so two tabs cannot both succeed. Others get `duplicate` and post nothing. |
| Research rule | The response that counts is the one with `capStatus = recorded`. There is exactly one per learner key. A `duplicate` response is excluded even if finished. |
| No reset | The lifecycle test's reset never applies to a survey activity. The admin recovery action (S6) only adds a completion, never removes one. The one exception is **Start over in a test course** (`docs/decisions/2026-12-test-mode.md`), for testers only; no real course may be a test course. |

**What remains possible, and why it is accepted:** a student who opens two tabs before finishing either can answer twice. The second response is marked `duplicate` and excluded, so the data holds no contradiction. Stopping the second tab *before* the consent question would need a claim step there, which would lock out a student who closed the tab just after it and never completed.

**Canvas's attempt limit is not enough on its own.** "Allowed attempts" counts submissions, not launches, so a second launch probably still reaches CAP, and it cannot see a second tab or an open Qualtrics tab. If Canvas offers it for external-tool assignments, set it to 1 as an extra layer (§8.7).

**Changing one's mind is not a retake.** A student who wants to withdraw consent does so through the researchers, who update the list before the end-of-term job. The consent text should say how (§8.8).

## 6. Failure cases

| Case | What happens | Remedy |
|---|---|---|
| The complete call fails (CAP down, wrong secret) | Qualtrics does not retry. The student has finished, but the landing page does not say Completed and no grade is posted. | An admin "mark complete" action fed by the list of finished learner keys from the Qualtrics export (§7, S6). `/survey/done` must **not** mark completion: anyone holding a ticket could call it without finishing. |
| The resolve call fails | The response has no learner key. | Survey flow branches: if `learnerKey` is empty, show "We couldn't connect your survey to CAP; please close this tab and start again from Canvas" and end without recording. |
| The student tries again after completing | The landing page shows no button; `/survey/start` refuses; an old open tab ends at `already_completed`. | None needed (§5a). |
| The student has two tabs open and finishes both | The first completion is `recorded`, the second `duplicate`. | The research rule counts only `recorded` (§5a). |
| The student closes the tab halfway | Qualtrics keeps the partial response; CAP shows Not started. | The student starts again from Canvas. Whether Qualtrics resumes the partial response depends on its settings. |

## 7. What CAP builds

See the work package for tasks and tests. In short: a **Completed** state on the landing page (needed by every activity), a `survey` activity kind holding its survey address, the ticket table `cap-survey-tickets`, the endpoints `/survey/start`, `/survey/resolve`, `/survey/complete` and the `/survey/done` page, an admin "mark complete" recovery action, and a setup guide for the Qualtrics side. The end-of-term keep-only job (§2.5) is separate and is needed by the end of the term, not week 1.

## 8. Open questions

1. ~~**A7 is on the critical path.**~~ **Done:** A7 was built and deployed on 2026-12-22 (`docs/decisions/2026-12-activity-binding.md`), and Kent tested three assignments, the survey among them, in the dev course.
2. ~~Which response counts if a learner key has more than one.~~ **Answered (§5a):** the one with `capStatus = recorded`. Arash should confirm the rule fits the analysis.
3. **Ticket lifetime:** 30 days is a guess. It must outlast a student who opens the survey and finishes days later, but nothing needs it after the term.
4. **Who builds the Qualtrics side** (embedded data, the two Web Service elements, the branches, the redirect, Anonymize responses). Probably Arash, from CAP's setup guide.
5. **Which role may "mark complete":** instructor (it changes a grade) or researcher (the list comes from the Qualtrics export).
6. **David** reviews the two server-to-server endpoints, the ticket table and the keep-only job.
7. **Canvas attempt limit (Mir):** does Canvas offer "allowed attempts" for an external-tool assignment, and does a limit of 1 block a second launch or only a second submission? Worth setting either way; not relied on (§5a).
8. **Withdrawal (Arash):** the consent text says how a student withdraws consent later, through the researchers, not by retaking the survey.

## 9. Alternatives considered

| Alternative | Why not |
|---|---|
| **Learner key in the survey address** | A student could edit it and attach their consent to another student's key (§4). |
| **Completion via the end-of-survey redirect** | The browser carries it, so it can be faked without finishing the survey. |
| **CAP polls the Qualtrics API for finished responses** | CAP would hold a Qualtrics API token able to read every response, including consent, which §2.2 rules out. |
| **A consent table in CAP** (store only consenting students' data from the start) | Kent decided against (2026-12-21): Qualtrics keeps consent, and the research team alone has access. |
| **A separate survey-launcher application** (the 2026-11-20 idea, when the survey needed students' email addresses) | No longer needed: the survey takes no email or name, so CAP's own verified launch and landing page do the job. |

## 10. As built (S1–S5, 2026-12-22)

Built by Claude for Kent (work package S1–S5). Deployed on dev 2026-12-22 (student `cap-demo-api` v18, admin `cap-admin-api` v2, table `cap-survey-tickets`); Kent set the secret and the survey-address allowlist in the console. Where the build settles a detail the design above left open, or differs from it:

| Topic | Built | Why |
|---|---|---|
| **Authoring** | A separate admin page, **Authoring → Surveys** (author role): ID, title, description and survey address. *Superseded 2026-12-24 (WP8 part B): surveys are created on **Instructor → Activities** (instructor role), as an activity with a title, description and survey address; no recipe is written. The allowlist applies as before.* The kind and address live in the activity's module config; the title and description in a minimal recipe, so the survey appears on the A7 setup page like any activity. | A survey has none of the authoring wizard's steps, so recipe fields in the wizard would carry nothing but the address. |
| **Start** | The landing button opens the student app's `/survey-start` page in the new tab. It calls `POST /survey/start` with the session token and replaces the tab's address with the survey address CAP returns. | The student app holds the session token, as for the activity button. Replacing the address leaves no CAP page in the tab's history to go back to. |
| **Address check** | On save and again at every start: `https`, a host on `SURVEY_HOST_ALLOWLIST` (an empty list refuses every address), no user name or password, and no `ct` already in the address. | §5. |
| **Rate limits** | After 20 wrong secrets from one address in 10 minutes, more wrong ones get 429. The right secret is **never** refused. The count lives in each function instance's memory. `/survey/start` is not limited separately: it needs a student's session token. | Qualtrics calls from servers it shares with every other Qualtrics customer. A limit that also refused the right secret would let anyone block real completions, and Qualtrics does not retry them. A long random secret cannot be guessed, so the limit only cuts noise. |
| **Ticket expiry** | Checked in code against the row's `ttl` (default 30 days, `SURVEY_TICKET_TTL_DAYS`), not left to DynamoDB, which deletes expired rows up to days late. | An expired ticket must fail on time. |
| **First completion wins** | One conditional write on the completion record stores the winning ticket's hash. It also refuses if the record is already completed another way, so the S6 recovery action can mark a learner complete by setting the status alone. Two tickets at once: one `recorded`, one `duplicate`. The same ticket twice: `recorded` both times, one grade post. | §5a. |
| **Grade post** | Waits up to 5 seconds (`SURVEY_GRADE_WAIT_MS`) before answering Qualtrics. If the post is slower or fails, the record stays owed and the next launch's grade retry posts it. A launch with no grade service records the completion with grade state `none`. | Lambda freezes after it answers, and the Web Service step should not hang. |
| **Completed on the landing page (S1)** | For every activity, read from the completion record, so it holds after a relaunch days later. Shows whether the grade was sent or is on its way. A finished activity or lifecycle test offers "Open the activity again" while its session is live. A survey shows no button. | §3.1, §5a. |
| **No reset, no retry** | Deleting a completion record refuses a survey activity, and a retry is refused with 409. | §5a. |
| **`/survey/done`** | Served by the backend as a static page (not cached). It reads and records nothing, and tries to close its tab. | §6: it must not mark completion. |
| **Logs** | `SURVEY_STARTED` and `SURVEY_COMPLETED` carry hash prefixes of the ticket and the completion record, never the ticket or the learner key. A test checks every log line. | §5. |

**Two older bugs fixed on the way:**
- Saving an activity's pass thresholds in the admin app replaced its whole module config, which erased its activity kind and simulator assignment.
- The grade-retry log line carried the learner key in its session field. It now carries a hash reference.

**Not built yet:** S6 (admin "mark complete"), the end-to-end test in S7 (the setup guide is `docs/qualtrics-survey-setup.md`), and S8.
