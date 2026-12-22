# Pre-launch review list: security and privacy decisions

**For:** David, for the review of the whole app before real students use it. **Started:** 2026-12-15 (Claude, for Kent), from the decision notes, the work package and `main` at `fa6a790`.

**Why this exists.** David is reviewing individual pull requests less often, so this page gathers in one place what was decided about identity, the Canvas launch, grades, stored learner data, logging, secrets and access. Each row says what was decided, how settled it is, where the reasoning lives, and what to check. It does not replace the notes it points to.

**Keeping it current.** Any pull request that changes identity, launch, privacy, what is stored, logging, secrets or access adds or updates a row in the same PR. Status values: **In place** (built and merged), **Decided** (agreed, not built), **Proposed** (written down, not agreed), **Open** (needs a decision), **Gap** (known weakness, not yet fixed).

Real Canvas addresses, client IDs, keys and learner identifiers never go in this file.

## 1. Launch and identity

| # | What | Status | Where | What David should check |
|---|---|---|---|---|
| 1 | **The launch token is verified:** signature, `iss`, `aud`, `deployment_id`, expiry, age and nonce (A1). Canvas Cloud uses one shared `iss` for every school's instance, so `aud` and `deployment_id` must be checked too. | **In place** (deployed 2026-12-21, v16; a real dev launch passed) | `docs/decisions/2026-12-launch-verification.md`; `launchVerification.test.ts`; `wp6` A1 | Check the list of checks (decision note §2) and the refusal reasons. A grade post after the change (Aliyah) is still to be re-tested. |
| 2 | **`state` and `nonce` are real:** a signed, ten-minute state carries a random nonce, and each nonce is accepted once (table `cap-lti-nonces`). No cookies, because login runs in the frame. | **In place** (deployed 2026-12-21, v16); David's view still requested | `docs/decisions/2026-12-launch-verification.md` §2–4 | The work package asked for David's view before building; it was built so it could be reviewed working. Review the approach and the accepted risk (no browser binding, §3). |
| 3 | The session token travels in the address after launch (`?token=`). | **Gap.** | `wp6` A3 | A one-time code design is requested before building. |
| 4 | A launch naming an unknown activity is accepted. | **Gap.** | `wp6` A4 | |
| 5 | `/session/:id` routes do not check that the id belongs to the caller's token. Ids are random, which limits the risk. | **Gap.** | decision note §7a "Found while building" | Add the check; David to review. |
| 6 | The app sends no framing policy, so any site can frame it. | **Gap.** | `wp6` A8 | `frame-ancestors` with the Canvas origins from configuration; no `X-Frame-Options`. |
| 7 | **Learner identity is an opaque key**, an HMAC of `iss` and `sub`, not a name or email. Canvas privacy level is `anonymous`. | In place (key); privacy level is Mir's report | `learnerKey.ts`; decision note §7a | Rotating the key secret changes every learner key and orphans stored records. Decide how that is handled before anyone rotates it. |
| 8 | **The activity is chosen by the launch's resource link ID**, with no custom parameters (Kent, 2026-12-03). It needs a binding kept by CAP. | **Decided**; binding design in review (PR 96). Course copies get new resource link IDs, so **staff map the IDs to activities at the start of each semester** (Kent, 2026-12-16) | decision note §7a; `wp6` A7 | The binding must come from a verified launch (row 1). Who creates a binding and what a student sees with none are open. |
| 9 | One Canvas key, client ID and deployment ID are held for the whole function. Dev and production will differ. | **Open** | `wp6` A6 | A registry design note was requested, not built. |
| 44 | **CAP will sign SAML assertions that sign students in to UCC's SAP** (plan B). The assertion names only the pool account (`LEARN-xxx`). UCC's test client is being set up to trust a **test** signing key whose private key is on Kent's machine; production gets a separate key in Secrets Manager. Nothing issues assertions yet. | **Decided** (test setup, 2026-12-21); not built | `docs/decisions/2026-12-sap-sso-plan-b.md` §3, §5, §9 | Before it is built: assertions only after a verified launch, an audit event per issuance (never the assertion itself), rate limit, off switch, short lifetime and one-time use, and who can read the signing key. Before production: the production instance never trusts the test key. |

## 2. Grade return

| # | What | Status | Where | What David should check |
|---|---|---|---|---|
| 10 | **Grades are posted by the server** through Canvas's AGS (Kent chose AGS over a scoped Canvas API, 2026-11-29). The browser is not involved. | Decided | decision note §4, §5 | |
| 11 | **The grade address comes from the launch token**, so it is only a claim until row 1 is fixed. B4 checks it against a **configured allowlist of Canvas grade hosts** after launch verification. Host equality with `LTI_PLATFORM_URL` cannot work (shared issuer). The token endpoint is configuration, never read from the launch. | Decided; B4 not built | decision note §7a surprise 1 and token request | Confirm the allowlist applies to the line item address and that nothing is sent to a host outside it. |
| 12 | **A failed attempt posts nothing; only a pass posts 1.0** (Kent, 2026-12-15). A later pass fills the gradebook line. B4 must record "not posted because not passed" so the admin view does not read it as a failure. | Decided; not built | `wp6` decisions table row 9 | What counts as a pass is still open (row 13). The lifecycle test activity's "Completed, not passed" button is a test tool and still posts 0.0 in the dev course. |
| 13 | What counts as passed. | **Open** | `wp6` decisions table row 8 | |
| 14 | **The completion record** is a separate durable table (`cap-completions`), one item per learner and activity, with a TTL (`COMPLETION_RECORD_TTL_DAYS`, default 120). It is written before the grade post, so a crash leaves it retryable. It holds `posting` (line item address, raw `sub`, context id, return address), which is server-side only. | In place | decision note §9; PR 93 | Confirm retention (row 15). The raw `sub` is needed verbatim for AGS and cannot be hashed. |
| 15 | Retention of the completion record. | **Open** | decision note §9.5, `wp6` row 10 | Default is 120 days; "until semester end" was the suggestion. Confirm or change. |
| 16 | **No endpoint returns the learner key, line item address, `sub` or return address.** The admin list shows a per-record hash (`recordRef`), status, attempts and reason codes. Logs use `recordRef`, never the learner key. Admin routes reject non-admins. | In place | PR 93, hardening commit 447e5a6 | Route-level tests for "rejects non-admin" and "omits `posting`" are a pending follow-up; today the tests call the service functions. |
| 17 | **`posting` is kept after the grade is posted.** It should be deleted once the grade is `posted` or `none`. | **Gap** (follow-up PR) | review of PR 93 | Data minimisation: keep personal values only while they are needed. |
| 18 | **Retry runs on the learner's next launch, waiting at most 3 seconds**, because Lambda freezes after the response and background work is unreliable. An admin-only action retries all pending grades. | In place | PR 93, `GRADE_RETRY_WAIT_MS` | No scheduled retry yet; it needs infrastructure. |
| 19 | The completion table scan follows every page (`LastEvaluatedKey`). | In place | PR 93 | The same was fixed for the Evaluations page in PR 91. |
| 20 | **Testing grade return against the real dev Canvas** is acceptable because only Aliyah, David and Kent are enrolled there (Kent, 2026-11-29). It is never done against production. | Decided | `wp6` §4 | |
| 21 | **The lifecycle test activity** (`TEST_ACTIVITY=on`, `LTI_DEFAULT_ACTIVITY_ID=lifecycle-test`) is switched on in dev. Its reset deletes only the test activity's own completion record. | In place; **must be off for real students** | `docs/lifecycle-test-activity.md` | Check the switch and the default activity before launch (section 5). |

### 2a. B3 tested on the deployed function (2026-12-16, Kent)

Run against the dev Canvas with the lifecycle test activity and `CANVAS_MODE=live`. Live mode still uses the unfinished grade code (placeholder token, posts to the line item address without `/scores`), so every post fails with `request:404` until B4 exists. That is expected and is what lets the failure path be tested.

| # | What | Status | What David should check |
|---|---|---|---|
| 32 | **Confirmed on the live function:** a completion is recorded before the post; a failed post leaves `failed` with the reason code `request:404` (no page, address or body); reset deletes the record; a relaunch retries the owed grade and leaves `status: completed`; the TTL is set from the completion time. | In place, verified | Still to confirm: the other test user's record was untouched by the reset, and no `COMPLETION_RECORD_FAILED` in the logs. |
| 33 | **A later failing attempt overwrites an owed pass.** A pass whose post failed was followed by a "not passed" completion; the record's `lastResult` became 0 and the owed 1.0 was lost. A failing completion also sets `gradeState: pending`, so a retry would post 0.0, against the decision that a failure posts nothing. | **Gap** (B4 design note) | Keep the owed score separate from the latest attempt's result, and make a failing completion mean "nothing to post" for real activities. Test: pass fails to post, then a fail, then a retry posts 1.0. |
| 34 | **A repeat completion does not reset the grade cycle.** `gradePostAttempts` counts across all attempts, and a stale `gradePostedAt` from an earlier success stays on a later `failed` record. | **Gap** (small, with B4) | Reset the attempts and clear the posted time and reason when a new completion starts a new grade cycle. A "give up after N tries" rule would otherwise be wrong. |
| 37 | **First real grade post to the dev gradebook succeeded (2026-12-18).** The failure before it was the dev key's Public JWK URL pointing at CAP's empty placeholder key set; fixed by serving the real public key (PR 102). | In place, verified once | Check that production's key registration is exercised with a real call when it is made, and that the registered address is updated when the API moves to a custom domain. |
| 35 | **Retakes after a pass.** Does the product allow them, and which result should the record keep (the landing page will show it, B5)? | **Open** | |

## 3. Access, secrets and logging

| # | What | Status | Where | What David should check |
|---|---|---|---|---|
| 36 | **The tool's public key is published** at `/.well-known/jwks.json`, derived from the private key and reduced to public members, so Canvas can fetch it (Public JWK URL). Missing or unreadable key answers 503. | In place when merged; whether the dev key uses it depends on Mir | `infra/lambda.md`; `toolKey.ts` | Confirm only public members are served and the address is stable before production registers it. |
| 38 | **The admin app runs as its own function** with its own role, secrets, token secret (`ADMIN_JWT_SECRET`), token audience (`cap-admin`) and address. The student function has no `/admin` route, no authoring route and no admin code in its bundle; the admin function has no launch, key-address or student-API route. A deployed function refuses to start without its own secret, or with an admin secret equal to the student one. | Built and **deployed** (2026-12-20/21) | `docs/decisions/2026-12-admin-split.md`; `appSplit.test.ts` | Check the token rules (different secret, audience, required role), the route lists in the decision note, and that no admin secret is in `cap/prod/app` after deploy. |
| 39 | **Admin sign-in is individual: one account per person, four separate roles (admin, instructor, researcher, author), signed in through Amazon Cognito (users created by hand), with the CAP account deciding access.** The server verifies Cognito's ID token itself; a person with a Cognito sign-in and no active CAP account gets nothing. Roles are read from the account on every request; admin is platform-only and does not include the other three; the last admin cannot be removed. The shared passkey is gone. | Built and **deployed** (2026-12-20/21) | `docs/decisions/2026-12-admin-roles.md`; `adminRoles.test.ts`, `adminAccounts.test.ts` | Check the route-to-roles table (decision note §3), that each person holds only the roles they need, and that research roles match the IRB's list. Check the token checks in `cognito.ts` and that the local-development sign-in cannot exist on a deployed function (row 42 covers MFA). |
| 40 | **The admin function holds the Canvas key**, so manual "retry all pending grades" works. The key is therefore readable by two functions' roles (and Aliyah, for the dev key). Over HTTP the button only re-sends owed grades to allowed Canvas hosts; it takes no score, learner or address. | **Decided** (Kent, 2026-12-20); David to confirm | Decision note §3 | Confirm the exposure is acceptable for production, where the key is more sensitive. The alternative (admin asks the student function to retry) is not built. The individual admin role (row 39) now guards a button that touches Canvas. |
| 42 | **Admin sign-in is a Cognito emailed one-time code (OTP) and nothing more.** Kent decided on 2026-12-20 not to require MFA for now, maybe later. A person's access is therefore as strong as their mailbox (campus mailboxes have their own protections). A second factor is a user-pool setting and can be added later without code changes. | **Accepted for now** (Kent) | `docs/decisions/2026-12-admin-roles.md` §4, §6 | Decide whether MFA must be on before real staff use real data (research and student transcripts are reachable from these accounts). Confirm self-sign-up is off, so only people created by hand can sign in, and that the pool's code delivery works for every team address. |
| 43 | **The admin app is a public Cognito app client** (authorization code with PKCE, no secret) with exact callback and sign-out addresses on `admin.opennote.org`. | **Open** (setup) | `docs/decisions/2026-12-admin-roles.md` §6 | Check the client has no secret, only the code grant, only the registered addresses, scopes `openid email`, and that the pool's users are the people we intend. |
| 41 | **Both functions can read the same DynamoDB tables.** Narrowing each function's role to the tables it needs is not done. | **Open** | `infra/lambda.md` | Decide whether to narrow before launch. |
| 22 | **Two secrets, split by audience.** `cap/prod/app` (session signing, learner-key, model key) is read by the function's role, Kent and Devin. `cap/lti-dev` (the dev Canvas key only) is read by the function's role and Aliyah. | In place | `infra/secrets.md`, `infra/access.md` | |
| 23 | **Aliyah's AWS access**, on her own sign-in with MFA: read the function's logs, read `cap/lti-dev`, deploy code to the **dev** function only (`UpdateFunctionCode`, `PublishVersion`). Deploy access is in effect the function's own access, so she could make the function read `cap/prod/app`. David accepted this for the dev deployment only. | In place (David agreed 2026-11-29) | `infra/access.md` | Before real students: rotate `cap/prod/app`, give production its own function, role, Canvas key and secrets, and give her no deploy right there (section 5). |
| 24 | **Environment variables are edited in the Lambda console, never with `update-function-configuration --environment`**, which replaces all of them. Devin deploys code only (`update-function-code`). | In place (practice) | `infra/lambda.md` | |
| 25 | **Logs hold** method and path (never the query string), event names with session IDs, reason codes and error text. No secrets, tokens or learner keys. Session IDs are not credentials but are sensitive while row 5 is open. | In place | `infra/access.md` "What the logs contain" | Anyone with log access sees session IDs. |
| 26 | **Dev and production are separate** (own function, role, Canvas key, secrets, deployment ID). Production does not exist yet. | **Open; deferred until grade posting is verified in dev** (Kent, 2026-12-16) | `infra/access.md`; questions 2 and 3 to Mir | Mir's answers on the production path and deployment ID are pending. |

## 4. Research data and conversation extracts

| # | What | Status | Where | What David should check |
|---|---|---|---|---|
| 27 | **`cap-evaluations` holds one de-identified record per completed attempt**: evaluation, transcript, attempt number. It does not hold abandoned conversations, check-in answers or sim events. | In place | `docs/extracting-conversations.md` | What is missing from the table is a research-design question as well as a privacy one. |
| 28 | **The extract tool is read-only.** It refuses to write inside a git repository, prints counts only, guards CSV cells starting with `= + - @`, and reports identifier-like text in learner turns as counts only. | In place (PR 90) | `docs/extracting-conversations.md`, `scripts/export-evaluations.ts` | Who may run it once the data is real, where the output lives, and how long it is kept are not decided. |
| 29 | **The data in the table today is synthetic test data.** IRB approval has been received. Real transcripts never go to Claude or any outside AI tool; analysis is planned on synthetic data and run locally under the IRB protocol. | Decided | Kent, 2026-12 | Confirm the IRB protocol covers the extract format and storage. |
| 30 | The Aurora research export (`POST /admin/research/export`) is a 501 stub. | Open | | |

## 4a. Dependencies

| # | What | Status | Where | What David should check |
|---|---|---|---|---|
| 31 | **GitHub reports 18 known vulnerabilities in the dependencies on `main`** (2 critical, 1 high, 15 moderate), as shown when pushing on 2026-12-15. They have not been triaged: which are in the deployed backend rather than in build or test tooling, and which are reachable. | **Open** | the repository's Dependabot alerts page (needs repository access) | Triage before launch; fix or accept each critical and high one with a reason. |

## 5. Before any real student launches

This is the list of things that must be true. Items marked (K) are Kent's to do in the console; (A) are Aliyah's work packages; (D) are for David to approve.

1. Launch verification is built and tested (A1), including `aud` and `deployment_id`; `state` and `nonce` are real (A2); unknown activities are refused (A4); the session-id check exists (row 5); framing is restricted (A8). (A, D)
2. The grade client (B4) is built with the host allowlist, and a failed attempt posts nothing. (A, D)
3. Production has its own function, role, Canvas key, deployment ID and secrets, and Aliyah has no deploy right there. (K, D)
4. `cap/prod/app` secrets are rotated. Rotating the learner-key secret is decided first (row 7). (K)
5. `TEST_ACTIVITY` is off and `LTI_DEFAULT_ACTIVITY_ID` is restored or removed in production. (K)
6. `CANVAS_MODE=live` has been exercised against the dev Canvas. The first post succeeded on 2026-12-18; a repeated post that overwrites rather than duplicates, and a real student enrolment (not the Test Student), are still to check. (A, K)
7. The retention period for the completion record is agreed and the table's TTL is on. (D, K)
8. The activity binding (A7) is designed and Mir's answers on course copies and the production path are recorded. (A, K)
9. The GitGuardian alert raised against the repository is resolved (closed as a false positive, or the secret it names is rotated). (K)
10. The extract tool's use, storage and access rules for real data are written down. (D)
11. The critical and high dependency alerts (row 31) are fixed or accepted with a written reason. (K, A, D)
12. The admin app is deployed as its own function (row 38): any `ADMIN_PASSKEY` is removed from `cap/prod/app`, the student zip has no admin app, and the admin address works. (K, D)
