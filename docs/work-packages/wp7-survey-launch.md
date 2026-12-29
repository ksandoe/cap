# Work package 7: the consent survey launch

**Status:** S0 and S1–S5 deployed on dev (2026-12-22, student v18, admin v2); S7 passed on the dev Canvas 2026-12-23 except the two-tab check, which moved to the readiness test protocol; S6 and S8 to do. Written by Claude as the architect, 2026-12-21. Who builds which task is Kent's call.
**Design:** `docs/decisions/2026-12-survey-launch.md`. Read it first: it says what was decided and why, and this page says what to build and how to know it works.
**Deadline:** week 1 of the Spring 2027 term, when students take the survey. S8 is needed only by the end of the term.

## Order

S0 (A7) and S1 come first and help every activity, not only the survey. S2 to S5 are the survey itself. S6 and S7 are needed before week 1; S8 before grades are final.

| Task | What | Depends on |
|---|---|---|
| S0 | **A7: choose the activity by the launch's resource link** (WP6; design in PR 96). Built and deployed 2026-12-22, `docs/decisions/2026-12-activity-binding.md` | A1 (deployed) |
| S1 | **Completed state on the landing page**. Built 2026-12-22 | B3 (deployed) |
| S2 | Survey activity kind and its survey address. Built 2026-12-22 | |
| S3 | Survey tickets and `/survey/start`. Built 2026-12-22 | S2 |
| S4 | `/survey/resolve` and `/survey/complete`. Built 2026-12-22 | S3 |
| S5 | `/survey/done` page and the landing page's survey wording. Built 2026-12-22 | S1, S3 |
| S6 | Admin "mark complete" recovery action | S4 |
| S7 | Qualtrics setup guide (written: `docs/qualtrics-survey-setup.md`), and one end-to-end test with a real test survey | S4, S5 |
| S8 | End-of-term "keep only consenting learners" job | independent |

## S1. Completed state on the landing page

Today `GET /session/status` returns `not_started`, `in_progress`, `saved` or `ended`, and the landing page shows `ended` as a warning. Add `completed`, read from the completion record for this learner and activity, so the page says "Completed" (and the grade state when there is one) instead.

**Done when:** a finished activity, a finished lifecycle test and a finished survey all show Completed in the frame, including after a relaunch from Canvas days later. Tests cover each status.

## S2. Survey activity kind

An activity (module) can be of kind `survey`, with a `surveyAddress`. Authors set it in the admin app. On save, the address must be `https` and its host must be on `SURVEY_HOST_ALLOWLIST` (a setting holding Chico State's Qualtrics host); otherwise refuse. A survey activity has no conversation, check-in or simulator, and the student app routes it to the survey hand-off, not `/wizard` (the same way `LaunchPage.tsx` routes the lifecycle test today).

**Done when:** an author can create a survey activity with an allowed address, and a disallowed host or `http` address is refused with a clear message.

**As built:** a separate admin page, Authoring → Surveys, instead of new recipe fields, so `publishDraft` and `draftFromRecipe` are unchanged (decision note §10).

## S3. Survey tickets and `/survey/start`

New table `cap-survey-tickets`: partition key `ticketHash` (string), time to live on `ttl`. A row holds the learner key, activity ID, session ID, created time and `ttl` (30 days to start with). `/survey/start` requires the student's session token, refuses any activity that is not a survey, refuses a learner who has already completed this survey (decision note §5a), checks the saved address against `SURVEY_HOST_ALLOWLIST` again, issues a ticket (32 random bytes, base64url), stores its SHA-256 hash, and redirects to `<surveyAddress>?ct=<ticket>`. It uses the same token hand-off as the existing activity button.

**Done when:** each press gives a new ticket; only the hash is stored; a non-survey session is refused; a completed learner is refused; the redirect host is always the saved address's host; nothing logs the ticket or learner key.

## S4. `/survey/resolve` and `/survey/complete`

Both are `POST`, JSON `{ "ct": "<ticket>" }`, and require the header `X-CAP-Survey-Secret` to equal `SURVEY_SERVICE_SECRET` (constant-time compare; the secret lives in `cap/prod/app`, so add its name to the Secrets Manager loader's allowlist in `config/secretsManager.ts`; with no secret set, both answer 503). Both are rate-limited and log only a reference (a hash prefix) and a reason.

- **resolve** returns `{ "status": "ok", "learnerKey": "lk-…" }` for a live ticket, `{ "status": "already_completed" }` (no key) if the ticket's learner has completed this survey, otherwise 404 with no detail.
- **complete** marks the activity complete for the ticket's learner and posts 1.0 through the existing completion record and grade client. It must work **from the completion record, not the session**: the student may finish days after the session has expired. **The first completion for a learner and survey wins** (a conditional write that records the winning ticket's hash): it returns `{ "status": "recorded" }`. A completion from any other ticket returns `{ "status": "duplicate" }` and posts nothing. The same ticket calling again gets the same answer as its first call. The request body is never stored and may hold nothing but the ticket; anything else is ignored.
- **No reset:** the lifecycle test's reset and any other code path that deletes a completion record must refuse a survey activity.

**Done when:** tests cover wrong secret (401), missing secret setting (503), unknown or expired ticket (404), `already_completed` from resolve, two tickets completing at the same time (exactly one `recorded`, one `duplicate`, one grade post), the same ticket completing twice (same answer, no second post), completion after the session has expired, reset refused for a survey, no ticket or learner key in any log line, and the grade post going to the same place a finished activity's would. Break each check on purpose and see a test fail.

## S5. `/survey/done` and survey wording

A static student page: "You're done. You can close this tab and return to Canvas." It tries `window.close()`. It reads nothing and records nothing. On the landing page, a survey activity's button says "Start the survey" and the status says "Not started". After completion the page says "Completed" and shows no button.

## S6. Admin "mark complete"

For the case where Qualtrics' complete call failed. An admin page takes a pasted list of learner keys (from the Qualtrics export of finished responses), shows how many match a survey activity's completion records, and on confirmation marks those complete and posts 1.0. It never stores the list. It only adds completions and never removes one, so it cannot open the survey to a retake. The role that may use it is an open question in the decision note (§8.5).

## S7. Qualtrics setup guide and end-to-end test

Write `docs/qualtrics-survey-setup.md` for whoever builds the survey (probably Arash):
1. Survey flow, first element: embedded data `ct` (from the address), and `learnerKey`, `resolveStatus` and `capStatus` (all empty).
2. Then a Web Service element: `POST https://coach.opennote.org/survey/resolve`, JSON body `{"ct": "${e://Field/ct}"}`, header `X-CAP-Survey-Secret`; response fields `status` saved to `resolveStatus` and `learnerKey` saved to `learnerKey`.
3. Branches: if `resolveStatus` is `already_completed`, show "You have already completed this survey" and end. If `learnerKey` is empty for any other reason, show the "start again from Canvas" message and end. Both come before the consent question.
4. The consent form and the survey; both consent branches rejoin.
5. A Web Service element: `POST https://coach.opennote.org/survey/complete`, same body and header; response field `status` saved to `capStatus`.
6. End of Survey: redirect to `https://coach.opennote.org/survey/done`.
7. Survey options: **Anonymize responses** on.
8. For the analysis: the counted response for each learner key is the one with `capStatus = recorded`; exclude `duplicate` and empty.

Then one end-to-end run on the dev Canvas with a test survey (synthetic answers only): launch, start, consent, complete, Completed in the frame, 1.0 in the dev gradebook, and the learner key in the Qualtrics response matching CAP's (check by the reference, not by pasting keys into chat or files). Then try to take it again three ways (relaunch from Canvas, reuse an old open tab, two tabs at once) and confirm: no button, `already_completed`, and exactly one `recorded` response.

## S8. End-of-term "keep only consenting learners" job

A script, run once by a researcher after grades are submitted. Input: a file of consenting learner keys exported from Qualtrics. It lists what CAP holds per learner key (sessions, saved state, simulator state, completion records, evaluations), shows counts of what would be kept and deleted, asks for confirmation, deletes everything for learner keys not on the list, and prints counts only. It never stores the list and refuses to write its output inside a git repository (like `scripts/export-evaluations.ts`). David reviews it before it is run on real data.

## Deploy steps (when S1 to S5 are merged)

1. Create the DynamoDB table `cap-survey-tickets` (partition key `ticketHash`, string; on demand; time to live on `ttl`). The function roles already cover `cap-*` tables.
2. Add `SURVEY_SERVICE_SECRET` to `cap/prod/app`: a random value of at least 32 characters, generated in your own terminal (`docs/qualtrics-survey-setup.md` has a command). Under 32 characters, or missing, resolve and complete answer 503.
3. In the console, set `SURVEY_HOST_ALLOWLIST` on **both** functions to the host of the survey's address (the admin app checks the address on save; the student function checks it again before redirecting). `SURVEY_TICKET_TTL_DAYS` (default 30), `SURVEY_GRADE_WAIT_MS` (default 5000) and `DYNAMODB_TABLE_SURVEY_TICKETS` (default `cap-survey-tickets`) can stay unset.
4. Deploy the student and admin functions.
5. In the admin app, Authoring → Surveys: create the survey with its address. Then launch the survey assignment once from Canvas and choose the survey on the setup page.
6. Give the secret to the person building the Qualtrics side by a private route, never in chat or a file in the repository. Then build the Qualtrics side (`docs/qualtrics-survey-setup.md`).
