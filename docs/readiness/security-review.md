# Security and privacy review for production (David)

**For:** David, who reviews and signs off. **Written:** 2026-12-28, revised 2026-12-30 (Claude, for Kent). **Review window:** 2027-01-02 to 01-05.

**What this is for.** Mir's team needs an independent view that the security and privacy design of what students use (the student app and its Canvas integration) is sound, that it is built as described, and that the production setup will be configured as intended. This document gives that review a scope, a method and a place to record the result. It builds on `docs/pre-launch-review-list.md`, which holds every decision with its status and reasoning ("row N" below refers to that list).

The result is one of three: **signed off**, **signed off with conditions** (listed), or **not signed off** (with reasons). Any of these is useful to Mir as long as it's honest.

## 1. Scope

**In scope:** the student function (`packages/backend`, student routes), the student web app, the Canvas LTI 1.3 integration (launch and grades), the dev and planned production AWS configuration that serves them, and the handling of student data.

**Out of scope for this review:** the staff app and staff function, and the consent survey, which are outside Mir's review (`README.md`). Nor is the SAP sign-in through CAP-issued SAML assertions (row 44): it is not built, and the pilot does not depend on it (Kent, 2026-12-30). If it is built before go-live, it gets its own review.

## 2. Method

1. **Trust boundaries.** For each boundary below, check how the other side is authenticated, what CAP accepts from it, what CAP sends, and what happens if that side is hostile or broken.

   | Boundary | Authenticated by | Main reference |
   |---|---|---|
   | Canvas → CAP (launch) | LTI 1.3 ID token: signature, `iss`, `aud`, `deployment_id`, expiry, nonce; signed `state` | rows 1, 2; `docs/decisions/2026-12-launch-verification.md` |
   | CAP → Canvas (grades) | Client-credentials token signed with CAP's private key; grade host allowlist | rows 10–12, 36, 37; `gradeService.ts` |
   | Browser → student function | Session token issued at launch | rows 3, 5, 25 |
   | People → AWS | Individual sign-ins; Secrets Manager split by audience | rows 22–24, 41; `infra/access.md`, `infra/secrets.md` |

2. **Code reading**, for the security-relevant modules: `services/lti/launchVerification.ts`, `services/lti/activityBinding.ts` and `setupPage.ts`, `services/grade/gradeService.ts`, `services/identity/launchCode.ts`, `routes/session.ts`, `config/framing.ts`, `services/lti/testMode.ts`, and the logging in each.
3. **Configuration evidence**, collected by Kent or Devin as **screenshots or text with values removed**: the student function's Lambda environment variable **names** (never values), its IAM role policy, Secrets Manager access, the DynamoDB TTL settings, the CloudWatch log retention, and the AWS account's root MFA and CloudTrail. Kent collects it with `infra/collect-config-evidence.ps1` (run in his own PowerShell or in AWS CloudShell, as the script's header describes; it reads names and settings, never a secret value, redacts the account ID, and adds a day of logs with a scan for tokens and keys) and sends the folder to David directly. The output never goes into the repository.
4. **Checks from outside, if you want them.** You can run the access tests yourself from your own student account in the dev course (`test-protocol.md` 5.1 to 5.3; 5.2 shows the dev test harness, by design). Your review doesn't depend on Aliyah's run, and you don't need to coordinate with her. Kent can forward her results later if you ask.

## 3. Open items that gate the package

These are the gaps in the pre-launch list that Mir is most likely to ask about. Each one is either fixed before 2027-01-06 (David reviews the fix) or accepted in writing with a reason.

| # | Item | Pre-launch row | Proposed | Decision (Kent) | David |
|---|---|---|---|---|---|
| 3.1 | **Session token in the address** after launch (`?token=`), so it can end up in browser history and logs | 3 | Fix: a short-lived, single-use code in the address, which the student app exchanges for the session token (A3) | Fix (Kent, 2026-12-28). **Built** in ksandoe/cap#124; deployed to dev 2026-12-29 (v22) | |
| 3.2 | **Any site can frame the app** | 6 | Fix: `Content-Security-Policy: frame-ancestors` with the Canvas origins from configuration, on the landing page, the student app and the launch response (A8) | Fix (Kent, 2026-12-28). **Built** in ksandoe/cap#124; deployed to dev 2026-12-29 (v22) with `FRAME_ANCESTORS` set; production must set it too | |
| 3.3 | **`/session/:id` routes don't check that the ID belongs to the caller's token** | 5 | Fix: reject a mismatch, with a test | Fix (Kent, 2026-12-28). **Built** in ksandoe/cap#124; deployed to dev 2026-12-29 (v22) | |
| 3.4 | **Dependency alerts untriaged** (21 open on 2026-12-29: 2 critical, 3 high) | 31 | Triage: which are in the deployed bundles and reachable; fix or accept each critical and high one with a reason | Fix (Kent, 2026-12-28). **Done** in ksandoe/cap#125: all upgraded except `quill` (moderate), which is accepted (pre-launch list §4a; the student app doesn't use it); deployed to dev 2026-12-29 (v22) | |
| 3.5 | Grade post overwrites and resets (owed pass lost by a later fail; attempts not reset) | 33, 34 | Check whether B4 (PR 99) closed them, and update the rows | Fix (Kent, 2026-12-30), since retakes are allowed. B4 had closed half (a failed attempt posts nothing). **Built** in ksandoe/cap#130: a failing retake keeps an owed pass owed, and a new attempt resets the grade cycle | |
| 3.6 | The student function can read every `cap-*` table, including staff tables it never uses | 41 | Decide: narrow each role to the tables it needs, or accept for the pilot | Accepted on dev; the production student function's new role is limited to the tables it uses (Kent, 2026-12-30; 5.1) | |
| 3.7 | `posting` (raw `sub`, grade address) kept after the grade is posted | 17 | Fix: delete it once the grade is `posted` or `none` | Fix (Kent, 2026-12-30). The raw `sub` and grade address were already deleted then. **Built** in ksandoe/cap#130: the rest of `posting` is emptied too | |

## 4. Privacy and data protection

| # | Check | Evidence | Result |
|---|---|---|---|
| 4.1 | Canvas privacy level is **anonymous** on the production key, and CAP never asks for names, emails or SIS IDs | Mir's key configuration; launch claims log (B0) | |
| 4.2 | The learner key is an HMAC of `iss` and `sub`. No endpoint returns the learner key, `sub`, grade address or return address | row 7, 16; `learnerKey.ts` | |
| 4.3 | **Rotating the learner-key secret** orphans stored records. What production does about it is decided before the secret is created | row 7 | |
| 4.4 | Logs never contain tokens, secrets, learner keys or query strings; sample a day of dev logs | row 25; CloudWatch | |
| 4.5 | **Retention: until a fixed date per term, 2027-12-31 for Spring 2027** (Kent, 2026-12-30; pre-launch row 15), for completion records, evaluation records and simulation state; logs 180 days. Check that `RECORD_EXPIRES_ON` is set, that time to live is on for all three tables, and the log retention setting | §2 step 3 | |
| 4.6 | Students can't see each other's work (sessions, simulation documents and completions are all keyed by the learner key) | code; `test-protocol.md` 4.4 | |

## 5. Production configuration checklist (Kent, checked by David)

Do this after Mir creates the production key and before the smoke test (`test-protocol.md` §7). It merges section 5 of the pre-launch list with what has been built since. For evidence, run `infra/collect-config-evidence.ps1` against the production function and version, with the smoke-test day as `-LogDay`.

| # | Item | Done (Kent) | Checked (David) |
|---|---|---|---|
| 5.1 | A production student function, separate from dev, with its own IAM role, limited to the DynamoDB tables the student function uses (row 41) | | |
| 5.2 | Production secrets, all newly generated (session signing, learner key, Canvas private key); none copied from dev | | |
| 5.3 | The Canvas key for production is readable only by the production roles and named people; Aliyah has no deploy right in production | | |
| 5.4 | `CAP_MODE` unset; no course marked as a test course; `TEST_ACTIVITY` and `LTI_DEFAULT_ACTIVITY_ID` absent | | |
| 5.5 | Production client ID, deployment ID, token endpoint and grade host allowlist set for production Canvas only | | |
| 5.6 | `FRAME_ANCESTORS` set on the production student function to the production Canvas origins only (the cold-start log shows no `FRAME_ANCESTORS_NOT_SET`); `test-protocol.md` 5.3 repeated against production | | |
| 5.7 | The production Public JWK URL on the Canvas key serves the production public key (check with one real grade post in the smoke test) | | |
| 5.8 | On-demand capacity or limits adequate for 500 students in week 1 | | |
| 5.9 | `RECORD_EXPIRES_ON` set on the production student function (no `RECORD_EXPIRY_*` warning at cold start); time to live on for `cap-completions`, `cap-sim-state`, `cap-evaluations`; log retention 180 days | | |
| 5.10 | The GitGuardian alert on the repository is resolved | | |
| 5.11 | A rollback version is noted for the function | | |
| 5.12 | **No developer test harness in production:** `NODE_ENV=production` and `ENABLE_DEV_ROUTES` not set on the production student function. Opening the production address by itself shows "Activities open from your Canvas course", not a simulated course with test students, and `/dev/modules` answers 404 (pre-launch row 52). It is on in dev, by design, for testing modules apart from Canvas | | |

## 6. Findings log

**Keep this log in your own copy and send it to Kent; never add findings to the repository.** The repository is public, and an unfixed weakness must not be published. Once each finding is fixed or accepted, Kent adds a summary here and to the package.

Add one row per finding. Severity: **High** (must be fixed before go-live), **Medium** (fix before go-live or accept in writing), **Low** (fix later).

| # | Finding | Severity | Owner | Status |
|---|---|---|---|---|
| | | | | |

## 7. Sign-off

| | |
|---|---|
| Result | Signed off / Signed off with conditions / Not signed off |
| Conditions or reasons | |
| Reviewer | David |
| Date | |
