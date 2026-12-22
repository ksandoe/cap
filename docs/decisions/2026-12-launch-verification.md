# Verifying Canvas launches (work package 6, A1 and A2)

**Date:** 2026-12-21. Written by Claude for Kent. **Status:** built in PR 109; **deployed 2026-12-21** as student function version 16, and a real launch from the Canvas dev assignment passed verification and reached the landing page. Kent asked for A1 to go ahead on 2026-12-21. The work package asked for David's view on the state and nonce approach (A2) before building; it is built so it can be reviewed as working code, and **David's review was requested in the pull request**. It was deployed before that review; only test users use the dev course, and David's view is still wanted before real students.

## 1. What was wrong

The launch step decoded Canvas's token without checking it, and the login step sent the literal placeholders `TODO_generate_state` and `TODO_generate_nonce`. Anyone who could post to `/lti/launch` could appear as any learner, choose the activity, and supply the grade address. Pre-launch rows 1 and 2.

## 2. What was decided

1. **Every launch is verified before anything in it is used** (`services/lti/launchVerification.ts`). The token must be signed with RS256 by a key in Canvas's published key set (`LTI_PLATFORM_JWKS_URL`); `iss` must equal `LTI_PLATFORM_URL`; `aud` must contain `LTI_CLIENT_ID` (and when it names several clients, `azp` must be ours); `exp` must not have passed, and `iat` must be at most ten minutes old, with a minute of clock allowance; `deployment_id` must equal `LTI_DEPLOYMENT_ID`; the message must be an `LtiResourceLinkRequest`, version `1.3.0`, with a resource link and a subject. Instructure-hosted Canvas signs every school's launches with the same keys and the same issuer, so **the `aud` and `deployment_id` checks are what make a launch ours.**
2. **State and nonce (A2): a signed state carries the nonce; a small table remembers used nonces.** At login CAP makes a random 256-bit nonce and a **state**: a token CAP signs (HS256) holding the nonce, valid for ten minutes. Login writes nothing. At launch CAP checks the state is its own and fresh, that the launch token's nonce is the one in the state, and then records the nonce as used in `cap-lti-nonces` with a conditional write. A second use of the same launch is refused. The row holds a SHA-256 of the nonce, not the nonce, and DynamoDB's time-to-live removes it about an hour after the state expires.
3. **No cookies.** The login runs inside a Canvas frame, where browsers often block cookies.
4. **The state's signing key is derived from `SESSION_JWT_SECRET`**, not the secret itself, because session tokens are verified with the raw secret and no audience: a state signed with the raw secret could otherwise be presented as a session token (tested). No new secret.
5. **Every setting is required.** If `LTI_PLATFORM_URL`, `LTI_PLATFORM_JWKS_URL`, `LTI_CLIENT_ID` or `LTI_DEPLOYMENT_ID` is missing, every launch is refused (503). The key-set address must be `https`.
6. **A refused launch is diagnosable without exposing anything** (most of A5). The student sees "LTI launch failed… give your instructor this reference: XXXXXXXX". The log line `LTI_LAUNCH_FAILED` carries the same reference and a reason, and nothing else: never the token, state, nonce, subject or an address. Reasons:

| Reason | Meaning | Usual fix |
|---|---|---|
| `NOT_CONFIGURED` | A launch setting is missing, or the key-set address is not https | Set it on the student function |
| `KEYS_UNAVAILABLE` | Canvas's key set could not be fetched | Check `LTI_PLATFORM_JWKS_URL`, and that the function can reach it |
| `TOKEN_SIGNATURE` | Not signed by a published Canvas key | Usually the wrong key-set address (test vs production Canvas) |
| `TOKEN_ISSUER` | `iss` is not `LTI_PLATFORM_URL` | Set `LTI_PLATFORM_URL` to the issuer Canvas actually sends |
| `TOKEN_AUDIENCE` | Not for our client ID | Check `LTI_CLIENT_ID` |
| `DEPLOYMENT` | Another deployment of the tool | Check `LTI_DEPLOYMENT_ID`; a second installation has its own (A6) |
| `TOKEN_EXPIRED` | Expired, more than ten minutes old, or a clock problem | Relaunch from Canvas |
| `STATE_INVALID`, `NONCE_MISMATCH`, `REPLAY` | Not a fresh launch from a login CAP started, or already used | Relaunch from Canvas; repeated cases deserve a look |
| `MESSAGE_TYPE`, `VERSION`, `TOKEN_INVALID`, `NO_SUBJECT`, `BAD_REQUEST` | Not a normal LTI 1.3 resource-link launch | Check the placement in Canvas |
| `NO_ACTIVITY` | Verified, but no activity is configured for it. **No longer used** since A7: an unmapped assignment shows the setup page | `docs/decisions/2026-12-activity-binding.md` |

7. **Learner keys do not change.** The key is still computed from the same `iss` and `sub`, now verified (tested).

## 3. Accepted risks

- **No browser binding.** Without a cookie, CAP cannot tell that the browser finishing a launch is the one that started the login. Someone could start a launch as themselves and trick another person's browser into finishing it, so the victim works in the attacker's session. It gives the attacker nothing of the victim's. Canvas's platform storage (postMessage) could add binding later.
- **The key set is cached** by the function and refetched when a token names an unknown key (key rotation), at most every 30 seconds.

## 4. Alternatives considered

| Alternative | Why not |
|---|---|
| A table row per login (state and nonce stored server-side) | Works, but every login request writes, including bots hitting the public login address. The signed state writes only on a real launch. |
| Signed state only, no table | No write at all, but the same launch could be replayed for ten minutes. |
| A cookie holding the state | Blocked in the Canvas frame by many browsers (the work package rules it out). |

## 5. Deployment

1. Create the DynamoDB table `cap-lti-nonces`: partition key `nonce` (string), on demand, **time to live on the attribute `ttl`**. The student function's role needs `dynamodb:PutItem` on it (its current role covers `cap-*` tables). Optional setting `DYNAMODB_TABLE_LTI_NONCES`, default `cap-lti-nonces`.
2. On the student function, confirm all four launch settings are set: `LTI_PLATFORM_URL` (the issuer Canvas sends), `LTI_PLATFORM_JWKS_URL`, `LTI_CLIENT_ID`, `LTI_DEPLOYMENT_ID`. Kent sets them in the console; the values are not written in the repository.
3. Deploy the student zip, launch once from the dev Canvas as a test student, and check the log for `LTI_LAUNCH_VALIDATED` (or a `LTI_LAUNCH_FAILED` reason, which says which setting to fix). Then Aliyah repeats her launch and grade-return tests.
4. If the coach.opennote.org cutover is under way, do this after it or before it, not in the middle, so a failure has one cause.
