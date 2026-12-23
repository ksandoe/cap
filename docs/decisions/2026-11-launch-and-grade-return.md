# Decision (proposed): launch in the Canvas frame, work in a new tab, grade returned by the server

**Date:** 2026-11-23. Written by Claude for Kent. **Status: proposed.** Not yet agreed with David, Mir or Aliyah.
**Follows:** `docs/decisions/2026-10-canvas-lti-atec.md` (phase 2 is the write-back of completion to Canvas).
**Basis:** the first successful Canvas dev launch (2026-11-22) and a read of `ltiService.ts`, `gradeService.ts`, `orchestratorService.ts` (`completeSession`, `createRetry`), `sessionDb.ts` and `app.ts` at `main`. Facts about Canvas are from my understanding of the standards and of Canvas, not from the dev instance; section 7 lists what to confirm.

## 1. What is proposed

The sequence Kent described:

1. **Launch to a landing page inside the Canvas frame.** The student opens an assignment in Canvas. The tool shows a short page in the frame: status and a button.
2. **The button opens CAP in a new browser tab.** The activity gets a full window. The new tab is signed in with a one-time code from the landing page, not by a second LTI launch.
3. **On completion the server posts the grade to Canvas (AGS)** and the landing page shows the result. The new tab's last screen offers "Return to Canvas".

Grade return does not depend on steps 1 and 2. It needs only an assignment launch (so there is a gradebook line) and the server. The landing page is a better experience on top of it, and it can come second.

## 2. Why this works

| Step | Mechanism |
|---|---|
| In-frame landing page | Canvas shows a tool launched from an assignment in an iframe. The launch is the same as today's, with a different placement. |
| New tab from the frame | A link with `target="_blank"` clicked in a frame is allowed. The new tab is first-party to CAP, so cookie rules do not bite. |
| Signing the new tab in | A short-lived, single-use code is placed on the link. The new tab exchanges it for the session token. This also replaces the session token that is currently placed in the address after launch. |
| Status in the Canvas frame | The landing page polls a status endpoint on our server with a short-lived token issued at launch. It returns a status only. |
| Grade | The server calls Canvas directly (AGS), using the line item address that arrives with each assignment launch. The browser is not involved. |
| "Return to Canvas" | The launch carries a return address that leads back to the Canvas page. Reaching it relaunches the tool and the landing page shows the new status. |

Two choices come from how browsers behave:
- **The two tabs do not talk to each other.** Browsers increasingly isolate storage inside embedded frames, so the frame and the new tab may not share anything. The server is the only meeting point.
- **No cookies for login state.** The OIDC login now runs inside the frame, where third-party cookies are often blocked. The `state` and `nonce` must live on the server or be signed values.

## 3. What is missing today

1. **Grade failures are lost.** `completeSession` posts the grade in a call whose errors are ignored, then deletes the session, including the grade address and the student's `sub`. A short Canvas outage loses the grade permanently.
2. **There is no completion record for a learner.** Only de-identified research records survive. A landing page has nothing to read, and a retry has nothing to retry from.
3. **A security gap.** The grade address comes from the launch token, which is not yet verified. A forged launch could point it at another server, and our server would send its Canvas access token there. Launch verification must come before grade posting, and the address must also be checked to belong to Canvas.
4. **The stub posts to the wrong address,** as I understand the AGS standard (scores go to the line item address with `/scores` added).
5. **No return address is read** from the launch.
6. **No framing policy.** The app sends no framing headers, so anyone can frame it. It should allow only Canvas.

## 4. Proposed design

- **Completion record (new, persistent).** One per learner and activity: learner key, activity id, status, attempt count, last result, grade state (`pending`, `posted`, `failed`), post attempts, and what is needed to post (line item address, raw `sub`, context id, return address). Server-side only; never returned to a browser. A time-to-live purges it at semester end.
- **Retry.** A completion writes the record as `pending` and tries to post. A failure leaves it pending and it is retried on the student's next launch and by an admin-only action. A scheduled job is a later option.
- **Token and key.** The tool's private key lives in AWS Secrets Manager. The server requests a Canvas token with a signed assertion and caches it.
- **Idempotent posting.** Posting the same result twice must not create two scores. Scores can be overwritten by a later one.
- **Placement.** Tool launched from an assignment. The key gets the score scope and, probably, the read-only line item scope. Kent is asking Mir.

## 5. Alternatives considered

| Alternative | Why not (for now) |
|---|---|
| **Canvas's own new-window behavior with no landing page** | Simplest and it works for grading, because an assignment can be set to open the tool in a new window. The Canvas frame shows nothing about status. It is a sensible first version of grade return, and the landing page can replace it. |
| **Scoped Canvas API instead of AGS** | ATEC knows it better. It means holding a Canvas credential with reach beyond this tool, and finding each student's assignment ourselves. AGS gives the right address in every launch and scopes the tool to its own line item. Kent proposes AGS. Mir's view is wanted. |
| **Tabs talking to each other (storage or messaging)** | Unreliable inside embedded frames because of storage isolation. |
| **Cookies for login state** | Blocked in many browsers inside an iframe. |
| **Keeping the session after completion** | Sessions are deleted on purpose (FERPA). A small purpose-built record is easier to explain and to purge. |

## 6. Consequences

- **David reviews** the completion record (new persistent per-learner data, including the raw `sub` already held server-side), the one-time code and the removal of the address token.
- **Launch verification comes first.** It is already the first item in Aliyah's package, and it now also protects the grade path.
- **Infrastructure for Kent:** a Secrets Manager secret for the private key, and permission for the function to read it. A scheduled retry would need more.
- **Work package:** `docs/work-packages/wp6-orchestration-testing-costs.md`, Part B (tasks B0 and B2 to B5; B1, the AGS comparison, was removed on 2026-11-29) and task A8.
- **Order:** verified launch, completion record and retry, AGS client, then landing page and "Return to Canvas".

## 7. To confirm with Mir or in the dev instance

1. The placement that lets the tool be used as an assignment, and whether the key needs anything else to do so.
2. Which scopes Canvas needs to put the line item in the launch and to accept a score.
3. That Canvas sends `launch_presentation.return_url` on assignment launches, and where it leads.
4. The exact AGS score path and content type (from the specification), and the dev instance's token endpoint address.
5. That a link inside the framed tool can open a new tab, that a later score overwrites an earlier one, and how the posting policy (automatic or manual) affects when the student sees the grade.
6. The production approval path for AGS. (AGS over the scoped API was decided by Kent on 2026-11-29; Mir's agreement is still to be confirmed.)

Grade return is tested against the real dev Canvas, not only against a fake (Kent, 2026-11-29): the dev course has only Aliyah, David and Kent enrolled. See the work package, Part B.

## 7a. Progress

**Landing page, first version (2026-11-30).** Built on the current sign-in mechanism, before the one-time code, the completion record and the grade client exist.
- A verified launch goes to `/landing` (switch `LTI_LANDING_PAGE=off` sends it to the activity directly, as before). The page checks whether it is inside a frame. In a frame, it shows the activity, the student's stage, and a link with `target="_blank"` that opens the activity in a new tab. As a whole window, it passes straight on to the activity.
- Status comes from `GET /session/status`, which reads the session from the token and always answers 200, including for a finished or deleted session. The shared API client sends the whole page elsewhere on a 404, so a polled endpoint must never return one.
- The page asks the host to resize the frame with the standard `lti.frameResize` message.
- **Not yet possible:** showing "completed", a score or "Return to Canvas". They need the completion record (B3), the grade client (B4) and the return address (B0 confirms it is sent).
- **Not decided by anyone yet:** whether Canvas reports an assignment launch as framed. The page does not depend on it, because it checks the frame itself. B0's log line (`launch_presentation.document_target`) is still worth reading.
- **Found while building:** the session routes under `/session/:id` do not check that the id in the address belongs to the token's session, so any valid token can read any session whose id it knows. Ids are random, which limits the risk, but the check should be added (Aliyah's list, David to review). The new status route avoids it by using the token's own session.

**B0 launch observation (2026-12-02, real dev assignment launch).** The `LTI_LAUNCH_CLAIMS` event (PR #87, deployed to the dev function) was read from CloudWatch after launching the test assignment. Only presence flags and restricted diagnostic values were recorded; no raw URLs, tokens, IDs, or custom parameter values were logged. Results:

| Question | Answer |
|---|---|
| Does Canvas send the AGS line item on an assignment launch? | **Yes** (`hasLineitem: true`) — B4 has its grade address |
| Which AGS scopes were granted? | **`score` only.** `lineitem`, `lineitem.readonly` and `result.readonly` were all absent (`otherCount: 0`). Enough to post scores; we cannot read line item details or results |
| Does Canvas send `launch_presentation.return_url`? | **Yes** (`hasReturnUrl: true`) — B5's "Return to Canvas" has its target |
| Does Canvas report an assignment launch as framed? | **Yes** — `document_target` was `iframe`, which *supports* the landing-page-in-frame design (the landing page itself has not been exercised by this launch) |
| Message type | `LtiResourceLinkRequest` — a normal assignment launch, not deep linking |
| Custom parameters | **None sent** (`customParamNames: []`). Activity resolution on this launch relied entirely on `LTI_DEFAULT_ACTIVITY_ID`. For real multi-activity use, custom parameters must be configured in Canvas or selection must move to resource-link/deep-linking (A7) |
| Does the line item host match the platform host? | **No** (`lineitemOnPlatformHost: false`) — see below |
| Does a launch from the course navigation link carry a line item? | **No** (`hasLineitem: false`, verified 2026-12-02). The nav-link launch otherwise looks identical: `score` scope, `return_url`, `iframe`, `LtiResourceLinkRequest`. **Grade return only exists on assignment launches** — other placements have no gradebook line |

**Surprises for B4:**

1. **The grade address's host differs from `LTI_PLATFORM_URL`'s host, and that is expected.** Observed: the AGS endpoint Canvas sends does not share a host with the configured platform URL (the exact hosts were deliberately not logged). Canvas cloud uses one shared issuer (`https://canvas.instructure.com`) for every institution's instance, and the grade address sits on the instance's own host, so the two do not match for dev or for production (from Canvas's launch documentation and Instructure community answers; not independently confirmed for this instance). Consequence: B4's "refuse a line item not on Canvas's host" check **cannot** be a host equality against `LTI_PLATFORM_URL`. It needs a configured allowlist of grade-service hosts (the dev instance now, production later), applied only after launch verification (A1), because the address comes from the launch token. Decide with David before building B4.
2. **Only the `score` scope was granted.** If B4 ever needs to read the line item (for example to confirm `scoreMaximum`), it cannot — `lineitem.readonly` would be sufficient for that and Mir would need to enable it on the dev key. Posting scores needs only `score`, which is present.
3. **No custom parameters on the dev assignment.** Expected in test mode (`LTI_DEFAULT_ACTIVITY_ID=lifecycle-test` resolves the activity), but it means the production placement must either carry an `activity_id` custom parameter or rely on the resource-link mechanism (A7) — worth confirming with Mir how the real activities will be distinguished.
4. **`iss` cannot tell dev from production.** Every Canvas cloud instance sends the same `iss`, so launch verification (A1) must also check `aud` (the client ID) and `deployment_id`. Check `LTI_PLATFORM_URL` in the dev function's settings: it should be the shared issuer address. If it is, nothing is misconfigured and dev launches will pass an `iss` check.

**Canvas dev key configuration (Mir's ticket report, 2026-12-03).** What the Canvas administrator says is set up on the dev key. This is a report from Mir, not something checked independently, except where B0 above confirms it. (Mir's "Phase 1 / Phase 2" are the Canvas setup stages, not the work-package phases.)

| Item | Setup |
|---|---|
| Key type | Manual LTI 1.3 key, Canvas development instance |
| Placements | Course Navigation (Phase 1) and `assignment_selection` (Phase 2) |
| Target link | The same fixed address for both placements; no Deep Linking. An instructor creates an assignment with Submission Type: External Tool and Canvas uses the configured address |
| Assignment placement message type | `LtiResourceLinkRequest` (B0 confirmed) |
| Privacy level | `anonymous`; identity is the `sub` claim, no name or email |
| AGS scopes | `https://purl.imsglobal.org/spec/lti-ags/scope/score` only (B0 confirmed: no `lineitem`, `lineitem.readonly` or `result.readonly`) |
| Deployment | Newer Canvas Apps model: one root-level deployment, availability limited through sub-account and course controls |
| Key pair | The existing developer key pair and public key are kept, so the dev key in `cap/lti-dev` stays valid |

**What this means for the design:**
- Because there is one fixed address and no Deep Linking, every assignment launches the same target and carries no custom parameters (B0 confirmed). Today the activity comes from `LTI_DEFAULT_ACTIVITY_ID`, one value for the whole function. That works for testing and cannot tell two activities apart. **Decided (Kent, 2026-12-03): no custom parameters for now; the activity is chosen by the launch's resource link ID** (A7). That needs a binding kept by CAP, from the resource link (with the issuer and deployment ID) to an activity. Still to design: who creates a binding (a staff page that lists launches with no binding, or the instructor on first launch, which needs launch verification first); what a launch with no binding shows the student; and what happens when a course is copied or an assignment is re-created (see the question below). The activity must come from the **verified** launch, and an unknown activity must be refused (today it is accepted).
- With one root-level deployment, one `deployment_id` covers the whole dev instance. Production will need its own key, client ID and deployment (open question below).
- `score` alone is enough to post a score to the grade line Canvas creates for the assignment. B4 does not need `lineitem` unless it must read or create grade lines.

**Questions for Mir, and what Kent has settled with her (reported by Kent, 2026-12-16):**
1. *Course copies and re-created assignments.* **Answered:** a deployment in a new course gets a new resource link ID. **Decided:** at the start of each semester, staff map the new resource link IDs to activities (A7, option 1: an admin binds each one). Custom parameters may be requested later, not now. Not asked or answered, and not needed for this first version: whether the launch also carries the earlier ID.
2. *Production path (separate key, client ID and deployment) and the timing for Spring 2027.* **Deferred** to a conversation with Mir when we are ready to move to production.
3. *Whether production gets a separate deployment ID.* Mir's answer is yes, but the production questions wait (see below).

**Priority (Kent, 2026-12-16).** The critical task now is to verify that CAP can post a grade to the Canvas gradebook (B4 against the dev instance). The production questions (key, deployment, timing, domain mapping) are addressed after that succeeds.

**First real grade post to the dev gradebook (2026-12-18, reported by Kent).** B4 (PR 99) posted a grade to the Canvas dev course from the lifecycle test activity with `CANVAS_MODE=live`. Getting there took four failed attempts at the token step, all `invalid_request` / `JSON::JWK::Set::KidNotFound`:
1. The first live post (before B4, 2026-12-16) failed with a Canvas "Page Not Found": the old stub posted to the line item address without `/scores` and with a placeholder token. That was the unfinished code, not Canvas.
2. With B4 deployed, `KidNotFound` with the key's thumbprint as `kid`; then with the `kid` from the public key file (`LTI_KEY_ID`); then with no `kid` (`LTI_KEY_ID=none`, PR 101); then against the dev instance's own token address. None of these changed the error, which showed the `kid` was not the cause. Aliyah confirmed the private key in `cap/lti-dev` is the pair of the public key file.
3. **Root cause:** the dev key in Canvas was registered with a **Public JWK URL**, the address of CAP's `/.well-known/jwks.json`, and that route was an empty placeholder (`{"keys":[]}`). Canvas fetched no key, so no `kid` could match. Mir found it ("no public keys at the JWK URL endpoint"). The first key JSON (2026-11-20) used `public_jwk_url`, and Mir's report of 2026-12-03 said the key configuration was being retained. Launches never use the tool's public key, so nothing failed until the first signed token request.
4. **Fix:** PR 102 serves the tool's real public key at that address (derived from `LTI_PRIVATE_KEY`, public members only, with the same `kid` rule as the grade client; 503 rather than an empty set when no key is configured). After it was deployed and Canvas fetched the key again, the post succeeded.

**Lessons.** An empty placeholder on a published address is worse than a 503, because the consumer reads it as "no key". A configuration that is not exercised until a later phase can hide a fault for weeks: check each registration (key, scopes, placements) with a real call when it is made. The address Mir registered is the API address, so it must be updated on the developer key when the API moves to a custom domain, and production needs its own registration.

Still to check: the score in the gradebook for a real student enrolment (Aliyah or David) and not the Test Student, a repeated post overwriting rather than duplicating, and a failed attempt posting nothing on a real activity.

**Token request for B4 (Mir's email, 2026-12-03; matches the endpoint she gave on 2026-11-26).** The grade client gets its access token with a `POST` to Canvas's shared token endpoint, `https://sso.canvaslms.com/login/oauth2/token`. Mir says the dev instance's own `/login/oauth2/token` address could also work; use the documented shared one unless it fails. The form body has four fields:
- `grant_type=client_credentials`
- `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer`
- `client_assertion=<a JWT signed with CAP's private key>` (the key in `cap/lti-dev`)
- `scope=https://purl.imsglobal.org/spec/lti-ags/scope/score`

Not in Mir's note and still to confirm against the real dev Canvas (the test activity's failure diagnostics will show Canvas's error if any is wrong): the assertion's claims (`iss` and `sub` the client ID, `aud` the token endpoint address used, a unique `jti`, short `exp`) and its `kid` header matching the key registered with Canvas. The token endpoint address is **configuration** (an environment variable), never read from the launch token, which is unverified.

## 8. Open decisions

- What counts as passed.
- **Decided (Kent, 2026-12-15): a failed attempt posts nothing; only a pass posts 1.0.** The gradebook line stays empty until the student passes, and a later pass fills it. B4 records "not posted because not passed" on the completion record, so the admin view does not read it as a failure. Still to settle with Parand: how an unfinished assignment should look to the student.
- Retention period for the completion record.
- Whether the landing page ships with the first version of grade return or just after it.

## 9. B3 completion record — proposed data model (for David's review)

**Status: proposal, not built.** David reviews this before code because it adds persistent per-learner data (work package B3). Basis: `wp6-orchestration-testing-costs.md` §4 B3, `orchestratorService.ts` (`completeSession`, `finishSession`, `createSession`), `sessionDb.ts`, `gradeService.ts` at `main`.

### 9.1 Why a new table

Sessions are deleted on completion on purpose (FERPA), and they carry a TTL measured in hours. Nothing keyed to the learner survives, so a failed grade post is currently unrecoverable (`finishSession` ignores the post result, then deletes the session — including the line item address and the raw `sub`). The completion record is the small durable exception: one item per learner per activity, kept long enough to retry a grade and to drive the landing page's status, then purged.

**Proposal:** a new DynamoDB table (`cap-completions`, name TBD) accessed through a `completionDb.ts` module shaped like `sessionDb.ts`, with a `USE_LOCAL_DB` JSON-store fallback for local dev. Not a new item type inside `cap-sessions`: session records are deleted and TTL'd in hours; mixing durable records into that table invites exactly the leak the deletion prevents.

### 9.2 Record shape

One item per **learner × activity**. Key: `learnerKey` (PK) + `activityId` (SK) — the learner key is the same opaque HMAC-of-`iss`+`sub` the session already stores as `canvasUuid`, so no new identifier is introduced. Querying by learner lists all their activities; scanning finds pending grades for the admin view and retry sweep.

| Field | Contents | Notes |
|---|---|---|
| `learnerKey` | opaque learner key (HMAC `iss`+`sub`) | already held server-side; never sent to a browser |
| `activityId` | the resolved activity (today `moduleId`; after A7, the resource-link binding's activity) | B3 does not depend on custom parameters (Kent, 2026-12-03) |
| `status` | `in_progress` \| `completed` | written at launch/resume and at completion; drives the landing page (B5) |
| `attemptCount` | integer | carried over from the session's `attemptNumber` |
| `lastResult` | `{ score, badgeAwarded }` of the latest completed attempt | `score` is the all-or-nothing 1.0/0.0 |
| `gradeState` | `pending` \| `posted` \| `failed` \| `none` | `none` when the launch carried no line item (nav-link placement) — nothing to post is not an error (B0 finding) |
| `gradePostAttempts` | integer | incremented on every post attempt |
| `gradeLastReason` | short reason code (e.g. `TOKEN_FETCH_FAILED`, `HTTP_4xx`, `TIMEOUT`) | non-sensitive; never a raw error body or URL |
| `gradePostedAt` | timestamp | set when `gradeState` becomes `posted` |
| `posting` | `{ lineItemUrl, ltiSub, ltiContextId, returnUrl }` | everything B4 needs to post without the session; **server-side only — no endpoint returns `lineItemUrl`, `ltiSub` or `returnUrl` to any browser, admin included** |
| `createdAt`, `updatedAt`, `completedAt` | timestamps | |
| `ttl` | epoch seconds | purges at the agreed retention point (open question below) |

### 9.3 Lifecycle

- **Launch/resume** (`createSession`, both new and resume paths): upsert the record — `status: in_progress`, refresh `posting` fields from the launch context (a new launch may carry a different line item or return URL), carry `attemptCount` forward. This is also what lets the landing page say "in progress" before any completion.
- **Completion** (`finishSession`, covering both `completeSession` and the lifecycle test activity): write the record as `status: completed`, `gradeState: pending` (or `none` if no line item), **before** attempting the post — so a crash mid-post still leaves a retryable record. Then attempt the grade post. Success → `posted` + `gradePostedAt`. Failure → stays `pending`, `gradePostAttempts` + 1, `gradeLastReason` set. The session is then deleted as today; badge issuance is unchanged.
- **Retry on next launch:** when `createSession` resumes or creates a session for a learner+activity whose record is `pending`, kick off a grade-post retry asynchronously (never block the launch). A `posted`/`none` record is not retried.
- **Admin retry:** an admin-only action lists `pending`/`failed` records and retries them. Kent must be able to see which grades are pending or failed — the admin view shows status, attempts, reason code and timestamps, but **not** `posting` (per the server-side-only rule above; if Kent needs the raw fields for debugging, that is a separate decision).
- **Idempotency:** AGS treats a score POST for the same user and line item as an overwrite, so a retry cannot create a second score — "done when" is satisfied by only retrying while `gradeState !== 'posted'`. Worth confirming the overwrite behavior against the dev Canvas during B4 testing (already on the B4 checklist).

### 9.4 What this does not do

- Does not verify the launch — the line item address is stored unverified until A1 lands; B4 must still host-check it before posting (allowlist, per surprise 1 above).
- Does not implement the actual AGS client — B4. B3 calls the existing `postGradeToCanvas` seam.
- Does not schedule retries — a scheduled job needs infrastructure from Kent; launch-triggered + admin retry is the v1.
- Does not touch research records (`evalDb`) — those stay de-identified; this record is operational, not research data.

### 9.5 Open questions for David

1. **Retention period.** Work-package default suggestion: until end of semester. Confirm, or align with whatever `evalDb` research records use.
2. **New table vs. reuse.** Is a separate `cap-completions` table acceptable, or should durable per-learner state live somewhere else? Requires Kent to create the table and grant the function access (same pattern as `cap-sessions`).
3. **`in_progress` staleness.** An interrupted session leaves `status: in_progress` until TTL — the landing page would say "in progress" for a dead session. Acceptable for v1, or should the record distinguish interrupted?
4. **`gradeState: 'none'`** for launches without a line item — okay to add this fourth state, or prefer `gradeState` absent?
5. **Raw `sub` and line item URL at rest.** These are new durable copies of values currently only in the session. Confirm the server-side-only handling is sufficient, or whether hashing/`sub`-only storage is preferred (note: `sub` is required verbatim for the AGS score POST — it cannot be hashed).

## 10. A7 — choosing the activity by resource link (design note)

**Status: design note, not built.** Work package A7. Basis: Kent's decision of 2026-12-03 (no custom parameters in the launch; the activity is chosen by the launch's resource link ID), Mir's dev-key configuration (§7a), and `ltiService.ts` (`resolveActivityId`, `handleLaunch`) at `main`.

### 10.1 The problem

Canvas launches every assignment to the same fixed target address with no custom parameters (B0 confirmed `customParamNames: []`). Today the activity comes from `LTI_DEFAULT_ACTIVITY_ID` — one value for the whole function, fine for testing, useless once a course has two activities. We need a way to answer, at launch time: *which activity does this resource link open?*

### 10.2 What the launch gives us to key on — and what the spec actually guarantees

From the launch token: `resource_link.id`, `context.id`, `deployment_id`, `iss`. The spec wording matters here, so quoting LTI 1.3 Core (§Resource link claim, 1EdTech):

> `id` (REQUIRED). Opaque identifier for a placement of an LTI resource link within a context that MUST be a stable and locally unique to the `deployment_id`. **This value MUST change if the link is copied or exported from one system or context and imported into another system or context.**

Two consequences:

- **Mir's answer is now spec-mandated, not Canvas behavior:** a copied course gets new `resource_link.id`s. Staff will map IDs to activities at the start of each semester — that is inherent to LTI 1.3, not a Canvas quirk we can engineer around.
- **"Locally unique to the `deployment_id`"** means the ID is unique within a deployment — the spec does *not* require it to be unique within a context, and the Advantage implementation guide goes further ("unique across the whole platform"). So `context.id` in the key is **redundant for uniqueness**. On the review question — does `context.id` mean every new course shell starts unbound and needs a fresh bind each semester? Yes, but the binding burden exists *with or without* `context.id`, because the spec forces new IDs on every copy. `context.id` adds zero extra work; it only guards against a platform that scopes IDs per context. Recommendation: keep the four-part tuple, treat `context.id` as belt-and-suspenders.

### 10.3 The binding table and exact key shape

Table `cap-activity-bindings` (Kent creates it; same pattern as `cap-completions`). Two attributes form the key:

- **Partition key `platformKey`** (String) = `iss|deployment_id` — e.g. `https://canvas.instructure.com|23`. One platform+deployment per partition; lets an admin `Query` every binding for a deployment.
- **Sort key `linkKey`** (String) = `context_id|resource_link_id` — e.g. `12345|a1b2…`. The four-part tuple becomes one item by concatenating with `|` separators; `iss`+`deployment_id` ride in the partition key.

Item attributes: `activityId`, `createdAt`, `createdBy`, `note`, `updatedAt`/`updatedBy` (a re-bind overwrites `activityId` and stamps these — see §10.6).

This is operational configuration, not learner data — no FERPA surface, no David review needed, but Kent creates the table. (Considered and rejected: deriving the binding from `lis_result_sourcedid` — that identifies a user's result cell for the assignment, not the activity — or from the line item URL, which is absent on non-assignment placements.)

### 10.4 Who creates a binding — v1 is admin/script only

Mir's answer settles the ordering: since every semester starts with unmapped IDs, **v1 is option 1 — an admin binds each link** (small admin action or seed script; there is one test assignment today). The "seen links" list is deferred.

On the attack question for the deferred list: until A1 verifies launch tokens, anything written from launch claims is attacker-controlled text. A forged launch could spam the list with junk tuples, or — worse — a staff member might trust a listed tuple and bind it without checking Canvas. The damage is bounded (a binding only maps a link to an activity; a fake ID matches no real launch), but the list would be *untrusted hints*, not facts. **Safe order: build it only after A1**, when entries come from verified launches; until then, admins bind from what they see in Canvas's own assignment list.

### 10.5 What a launch with no binding shows the student

An unbound resource link resolves to **no activity**, and the launch is refused to a small "this activity is not available yet" page — not a 500, not the default activity. Refusing is the honest behavior: guessing an activity would grade the student against the wrong rubric.

### 10.6 `LTI_DEFAULT_ACTIVITY_ID`, test assignment, and re-binds

- **The default goes away entirely.** Resolution becomes: look up `(iss, deployment_id, context_id, resource_link_id)` → `activityId`; no row → unbound page. There is no fallback — that is the point of A4 folding in here. The lifecycle test assignment gets its binding the same way as everything else: an admin/script row pointing its dev `resource_link.id` at the test activity. Until that row exists, test launches hit the unbound page — so the binding row is a deploy prerequisite, documented alongside the table creation.
- **Re-binding mid-flight:** allowed but flagged, not refused. If a link is re-bound from activity A to B after learners have started, their A records stay under A (keyed by `learnerKey`+`activityId`) and new launches resolve to B — students effectively restart. Refusing outright would strand a legitimately moved assignment; silently allowing hides a real mistake. The admin bind action should count existing completion records for the old `activityId` and require an explicit confirm when the count is non-zero. (Cheap to compute with the existing paginated scan pattern from B3.)

### 10.7 Ordering constraints

- **A1 before any launch-derived writes.** Binding *reads* can ship before A1 (a forged launch at worst resolves to a real activity — same risk as today's default). Anything that *writes* from launch claims waits for verification.
- **B3 is unaffected:** the completion record stores whatever `moduleId` resolution produced; bindings just change how `moduleId` is chosen.
- **A4 folds in:** "no binding" is the unknown-activity case.

### 10.8 Open questions

1. Table name confirmation and creation (Kent).
2. Whether `context.id` earns its place in `linkKey` long-term, or gets dropped once we see real Canvas keys (recommendation above: keep it).
3. Re-bind warning threshold — confirm "any records for old activity" is the right trigger, or whether in-progress-only should warn harder.
