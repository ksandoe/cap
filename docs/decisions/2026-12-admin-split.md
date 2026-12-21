# Decision: the admin app runs as its own function, with its own address and its own token secret

**Date:** 2026-12-20. Written by Claude for Kent. **Status:** decided by Kent on 2026-12-20 ("keep the student app on Lambda, separate it from the admin app"); built in the pull request that adds this note. **Deployed** (the student and admin functions are live; the admin app is at `admin.opennote.org`; Kent signed in through Cognito end to end, which proved the token check against the real pool). *Update, same day:* the shared admin passkey described below was replaced by individual accounts with roles before anything was deployed; see `2026-12-admin-roles.md`. Where this note says "passkey", read "sign-in".
**Builds on:** `docs/decisions/2026-11-launch-and-grade-return.md` and `infra/lambda.md`.

## 1. The problem

One Lambda (`cap-demo-api`) served the API, the student app and the admin app from one origin, and signed student and admin tokens with the **same** secret (`SESSION_JWT_SECRET`). "Admin" was only a `role` claim inside the token. So:

- anything that could read or misuse the student secret could mint an admin token;
- the admin sign-in, the SAP pool import, recipe authoring, instructor and researcher views of student evaluations, and the grade-retry route all lived in the same process and the same IAM role as the student launch path;
- both apps shared one browser origin, so anything stored in the browser by one was readable by a script in the other.

## 2. What was decided

1. **Two functions from one codebase.** The student function serves the Canvas launch, the student API and the student app. The admin function serves `/admin/*` and the admin app. Each has its own bundle, its own role and its own secrets. Deploys stay `update-function-code`, now one per function.
2. **A separate admin token.** Admin tokens are signed with `ADMIN_JWT_SECRET`, carry the audience `cap-admin`, and must carry a role. The student function cannot verify or issue them. The admin function cannot verify student tokens.
3. **Distinct secrets are enforced.** A deployed function refuses to start if `ADMIN_JWT_SECRET` is missing, is the public default, or equals `SESSION_JWT_SECRET`.
4. **Authoring moves under `/admin/recipe`.** It was `/recipe`, shared with the student wizard's read of a recipe. The student function now has only `GET /recipe/:moduleId`. The admin app's calls change to `/admin/recipe/...`.
5. **Its own address** for the admin function: `admin.opennote.org` (Kent, 2026-12-20; the student app is `coach.opennote.org`). Not part of the student cutover: Canvas and UCC never see it.
6. **The combined app remains for local development and tests only.** It refuses to start inside a Lambda.

## 3. What each function holds

| | Student function | Admin function |
|---|---|---|
| Token secret | `SESSION_JWT_SECRET` | `ADMIN_JWT_SECRET` |
| Learner key secret | yes | no |
| Admin accounts and sign-in (table `cap-admin-users`, mail) | no | yes |
| Canvas private key (grade posting) | yes | **yes** (decided by Kent, 2026-12-20; see §3) |
| Model key | yes (the assessment conversation) | yes (recipe authoring) |
| Routes | `/lti`, `/session`, `/assessment`, `/recipe/:id`, `/sim`, `/test-activity`, `/img`, `/health`, the key address, the student app, `/dev` when enabled | `/admin`, `/img`, `/health`, the admin app |

**A correction to what I told Kent before building.** I said the admin side never touches the Canvas key. That was wrong: `POST /admin/grades/retry-pending` calls the grade client, which signs with `LTI_PRIVATE_KEY`. I had only searched the services folder, not the route wiring. So the admin function has a choice:

**Decided by Kent (2026-12-20): the admin function holds the key, so the "retry all pending grades" button works.** Staff should be able to clear owed grades after a Canvas outage without waiting for each student to relaunch.

How, with no code change: point the admin function at both secrets, `APP_SECRETS_ID=cap/prod/admin,cap/lti-dev` (a name is taken from the one secret that has it; a test covers this), let its role read both, and set the grade client's non-secret settings on it as on the student function: `LTI_CLIENT_ID`, `LTI_TOKEN_URL`, `LTI_KEY_ID` and `LTI_GRADE_HOST_ALLOWLIST`. It needs none of the launch settings (`LTI_REDIRECT_URI`, `FRONTEND_URL`, and so on). Without the allowlist the grade client refuses to post (the host check runs before any request), so a missing setting fails closed with a named reason.

What this costs, stated plainly:
- A second function now holds the Canvas key, so the key's exposure doubles from one function to two. Anyone who can read the function's configuration or run code in it could sign Canvas requests. The key is the **dev** key today, and its secret (`cap/lti-dev`) was already readable by Aliyah and the student function's role.
- Over HTTP the button can do very little. It takes no input: it only re-sends grades that are already owed, from stored records, to the allowed Canvas hosts. Someone with the team passkey cannot choose a score, a learner or a destination through it.
- It now sits behind the admin role, which a person holds individually (`2026-12-admin-roles.md`).
- Retry posts whatever the record says is owed. Finding 33 (a later failing attempt can overwrite an owed pass, so a retry could post 0.0) applies to the button exactly as it does to relaunch; it is fixed in the B4 follow-up, not here.

The cleaner alternative (the admin function asks the student function to retry, so only one function holds the key) is still available and would reverse this decision at no cost to the interface. It is not built.

## 4. What this does not fix

- ~~The admin sign-in is one shared team passkey.~~ Replaced by individual accounts with roles and Cognito sign-in (`2026-12-admin-roles.md`). Institutional sign-in remains a possible later step.
- The session token still travels in the redirect URL to the student app (existing design).
- Both functions still read the same DynamoDB tables. Narrowing each role to the tables it needs is possible later; it is not done here.

## 5. Alternatives considered

| Alternative | Why not |
|---|---|
| Separate hostname only, same function | Same secret, same role, same blast radius. It changes the browser origin and nothing else. |
| Amplify (or S3 and CloudFront) for the admin app | The admin app is a static page calling `/admin`. Hosting it elsewhere adds cross-origin setup without separating the API, which is where the sensitive routes are. |
| Keep one function, add a second admin secret | Helps token forgery, not the shared process or the shared role. |

## 6. Deployment order

1. Merge the code. Existing deployment is unaffected until a new zip is built.
2. Create the admin secret `cap/prod/admin` (`ADMIN_JWT_SECRET`, `OPENAI_API_KEY`) and a role that can read only it.
3. Create the admin function from the admin zip (same handler name), with its own environment, and an address for it.
4. Check sign-in and the pages on the new address (the table, mail and first admin steps are in `2026-12-admin-roles.md` §6).
5. Deploy the student zip (no admin app, no admin routes). Remove any `ADMIN_PASSKEY` from `cap/prod/app`.
6. Sign-ins on the old combined address stop working at step 5: staff use the new address.

Details: `infra/lambda.md`, `infra/aws-setup.md`, `infra/secrets.md`.
