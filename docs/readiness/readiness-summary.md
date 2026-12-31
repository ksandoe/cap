# CAP readiness summary for production Canvas

**For:** Mir and the Canvas administration team.
**From:** Kent Sandoe (PI). **Status:** DRAFT, 2026-12-30. The test and review results are still to be filled in.

> Draft notes, removed before sending: this file becomes a short Word or PDF document once the test and security results are in (`README.md`). It covers what students and instructors meet in Canvas, and nothing else (`README.md`, "What this package covers"). Never write Canvas addresses, client IDs, deployment IDs, keys or secrets in it. Describe them instead (for example, "the dev key's client ID").

## 1. What CAP is

CAP (Conversational Assessment Platform) is a campus-built teaching tool, funded by a CSU LIFT award, for MINS 301 (fully online, 300 to 500 students a semester). A student opens a CAP assignment in Canvas, does a hands-on task on SAP, and then has a short reflective conversation with an AI coach about it. CAP records completion and sends a completion grade back to the Canvas gradebook.

The pilot runs in MINS 301 in Spring 2027, from 2027-01-25.

## 2. What CAP asks of Canvas

The same configuration as the dev key Mir set up in December 2026, which has been in use since then.

| Item | Request |
|---|---|
| Key type | LTI 1.3 developer key, configured manually |
| Placements | `assignment_selection` only (CAP is used as External Tool assignments). The dev key also had Course Navigation, for testing; production does not need it. |
| Message type | `LtiResourceLinkRequest`; no Deep Linking |
| Target link | One fixed launch address on CAP's API |
| Custom parameters | None. CAP chooses the activity from the launch's resource link ID; an instructor maps each assignment once, at its first launch. |
| Privacy level | **Anonymous.** CAP receives Canvas's opaque `sub`, never a name, email or SIS ID. |
| Services and scopes | AGS **score** scope only (`https://purl.imsglobal.org/spec/lti-ags/scope/score`). No line item management, no reading results, no names and roles service. |
| Public key | CAP publishes its public key at `/.well-known/jwks.json` (Public JWK URL); Canvas fetches it to verify CAP's token requests |
| Availability | Limited to the MINS 301 course |

## 3. How it works in a course

1. An instructor creates an assignment with Submission Type **External Tool** and chooses CAP.
2. The first time the assignment is opened, CAP shows the instructor a setup page and they choose the activity it opens. Only Canvas instructor, TA, designer and administrator roles may choose; a student who opens an assignment that is not set up sees "not set up yet". CAP enforces one assignment per activity per course.
3. A student opens the assignment. CAP verifies the launch (§6). The Canvas frame shows a small status page with a button that opens the activity in a new tab, because the activity needs more room than the frame gives.
4. The student works in the new tab. They can leave and come back; CAP resumes where they stopped. A saved activity is kept for 7 days.
5. When the student finishes, CAP's **server** posts the grade to Canvas through AGS, whatever the browser is doing. The status page in the Canvas frame shows "Completed". A failed post is retried.
6. What counts as completed, and whether a student may retake an activity, are the instructor's decisions. Retakes are allowed. The grade in Canvas stays the instructor's to adjust, as for any assignment.

Course copies give each assignment a new resource link ID, so each term's assignments are set up again at their first launch (agreed with Mir, December 2026).

## 4. What CAP receives and what it keeps

From Canvas, CAP uses: `sub` (opaque user ID), issuer, client ID and deployment ID (to verify the launch), course context ID and title, resource link ID and title, roles, the AGS grade address, and the return address. No names or emails.

**Retention:** CAP deletes the student records below on a fixed date set for each term: **2027-12-31** for the Spring 2027 pilot. Each row says how.

CAP turns `sub` into a **learner key**, a keyed hash (HMAC) that cannot be reversed without CAP's secret. Everything CAP stores about a student is keyed by the learner key, except where noted below.

| What | Where | Holds | Kept for |
|---|---|---|---|
| Activity session | DynamoDB `cap-sessions` | Progress through the activity, including the conversation while it is in progress | Deleted on completion; otherwise 8 hours after the last activity, or 7 days if the student saves it to resume (TTL) |
| Completion record | `cap-completions` | Status, attempts, result, grade state; and, only while a grade is owed, the grade address, raw `sub`, context ID and return address, deleted once the grade is posted (server side only, never returned by any endpoint) | Until 2027-12-31 (TTL) |
| Evaluation record | `cap-evaluations` | The completed conversation and its evaluation, for the course and for IRB-approved research. No name or email. | Until 2027-12-31 (TTL) |
| Simulation state | `cap-sim-state` | SAP simulation documents and events, where an activity uses CAP's built-in simulation | Until 2027-12-31 (TTL) |
| Assignment mappings | `cap-activity-bindings` | Canvas course, resource link and titles, and the chosen activity. No student data. | Until removed |
| Launch safety | `cap-lti-nonces`, `cap-launch-codes` | Used nonces; one-time launch codes, stored hashed | Minutes (TTL) |
| Activity content | `cap-recipes` and others | The activities and questions students see. No student data. | Permanent |
| Logs | CloudWatch | Method and path (never the query string), event names, reason codes, session IDs. No tokens, secrets or learner keys. | 180 days (CloudWatch retention setting) |

## 5. Where it runs

CAP runs on **Amazon Web Services**, in the PI's own AWS account, region **us-east-1** (N. Virginia): AWS Lambda (the student-facing function), DynamoDB, Secrets Manager and CloudWatch. AWS holds everything in §4.

## 6. Security controls

The full record is `docs/pre-launch-review-list.md`. David's review checks each control (`security-review.md`).

- **Launch verification:** the LTI 1.3 ID token's signature, issuer, audience (client ID), deployment ID, expiry, age and nonce are checked. `state` is signed and short-lived; each nonce is accepted once.
- **Session tokens never travel in an address.** A launch carries a one-time code that works once, for two minutes, and the app swaps it for the session token, which it keeps in memory only.
- **A student's token reaches only that student's own session.**
- **Only Canvas may frame CAP** (a `frame-ancestors` policy listing the Canvas addresses).
- **The activity comes from the verified launch**, and only instructor-type roles can map an assignment.
- **Grades are posted by the server** with a client-credentials token signed by CAP's private key, and only to grade hosts on a configured allowlist. A grade Canvas refuses for good (for example, an instructor testing as themselves) is not retried.
- **Secrets** live in AWS Secrets Manager. Code is deployed by a named person; configuration changes are made in the AWS console.
- **Test features are off in production.** Production runs with `CAP_MODE` unset, and no real course is marked as a test course.
- **Dependencies:** known vulnerability alerts were triaged on 2026-12-29 and fixed. The one remaining moderate alert is in a component the student app does not use, and is accepted with a written reason.

## 7. Testing evidence

- **Functional testing on the dev Canvas** by Aliyah (student developer on the project), following the written protocol in `test-protocol.md` step by step, against one fixed deployed version, on **(date)**. The dev run used CAP's test mode, which lets a student set up assignments and adds a test banner; everything else (launch, progress, grades, access) behaves as in production. The production rules (only instructors set up assignments, no test features) are checked in the production sandbox course (§10, item 3; `test-protocol.md` §7). Result: **(n of n gating tests passed; exceptions listed)**.
- **Security and privacy review** by David, following `security-review.md`, on **(date)**. Result: **(signed off / signed off with conditions)**.
- **Automated tests:** **(n)** backend tests run on every change. Changes merge only with passing checks and the PI's approval.
- **Already shown on the dev Canvas** (December 2026): verified launches, the first real grade post, and assignment mapping at first launch.

## 8. Known limitations and open items

| Item | Status | Why it is acceptable for the pilot, or when it closes |
|---|---|---|
| **(Others from the gate list that remain open on the day it is sent.)** | | |

## 9. Operating it during the term

- **Contact:** Kent Sandoe, PI and technical contact.
- **Monitoring:** CloudWatch logs and errors. Owed grades are visible to the CAP team and can be re-sent.
- **Turning it off:** Mir can disable the developer key or limit its availability; the instructor can unpublish the assignments. CAP's function can be stopped in AWS. Students' completed grades stay in Canvas.
- **Rollback:** every deployment is a numbered Lambda version, so the previous version can be restored in minutes.
- **After the term:** student records are deleted on 2027-12-31 (§4). Each later term gets its own date.

## 10. What we ask of Mir's team

1. A production LTI 1.3 developer key with the configuration in §2, and its deployment, limited to MINS 301.
2. The production key's Public JWK URL set to CAP's production key address (given separately, not in this document).
3. A sandbox course on production Canvas, with Kent as instructor and Aliyah enrolled as a student, to test the production rules and run a short smoke test before students arrive (`test-protocol.md` §7).
4. Any questions or conditions, which we will answer in this document before go-live.
