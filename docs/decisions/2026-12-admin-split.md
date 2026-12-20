# Decision: the admin app runs as its own function, with its own address and its own token secret

**Date:** 2026-12-20. Written by Claude for Kent. **Status:** decided by Kent on 2026-12-20 ("keep the student app on Lambda, separate it from the admin app"); built in the pull request that adds this note. **Not yet deployed.**
**Builds on:** `docs/decisions/2026-11-launch-and-grade-return.md` and `infra/lambda.md`.

## 1. The problem

One Lambda (`cap-demo-api`) served the API, the student app and the admin app from one origin, and signed student and admin tokens with the **same** secret (`SESSION_JWT_SECRET`). "Admin" was only a `role` claim inside the token. So:

- anything that could read or misuse the student secret could mint an admin token;
- the admin passkey, the SAP pool import, recipe authoring, instructor and researcher views of student evaluations, and the grade-retry route all lived in the same process and the same IAM role as the student launch path;
- both apps shared one browser origin, so anything stored in the browser by one was readable by a script in the other.

## 2. What was decided

1. **Two functions from one codebase.** The student function serves the Canvas launch, the student API and the student app. The admin function serves `/admin/*` and the admin app. Each has its own bundle, its own role and its own secrets. Deploys stay `update-function-code`, now one per function.
2. **A separate admin token.** Admin tokens are signed with `ADMIN_JWT_SECRET`, carry the audience `cap-admin`, and must carry a role. The student function cannot verify or issue them. The admin function cannot verify student tokens.
3. **Distinct secrets are enforced.** A deployed function refuses to start if `ADMIN_JWT_SECRET` is missing, is the public default, or equals `SESSION_JWT_SECRET`.
4. **Authoring moves under `/admin/recipe`.** It was `/recipe`, shared with the student wizard's read of a recipe. The student function now has only `GET /recipe/:moduleId`. The admin app's calls change to `/admin/recipe/...`.
5. **Its own address** for the admin function, such as `admin.coach.opennote.org`. Not part of the student cutover: Canvas and UCC never see it.
6. **The combined app remains for local development and tests only.** It refuses to start inside a Lambda.

## 3. What each function holds

| | Student function | Admin function |
|---|---|---|
| Token secret | `SESSION_JWT_SECRET` | `ADMIN_JWT_SECRET` |
| Learner key secret | yes | no |
| Admin passkey | no | yes |
| Canvas private key (grade posting) | yes | **no by default** (see below) |
| Model key | yes (the assessment conversation) | yes (recipe authoring) |
| Routes | `/lti`, `/session`, `/assessment`, `/recipe/:id`, `/sim`, `/test-activity`, `/img`, `/health`, the key address, the student app, `/dev` when enabled | `/admin`, `/img`, `/health`, the admin app |

**A correction to what I told Kent before building.** I said the admin side never touches the Canvas key. That was wrong: `POST /admin/grades/retry-pending` calls the grade client, which signs with `LTI_PRIVATE_KEY`. I had only searched the services folder, not the route wiring. So the admin function has a choice:

- **Without the key (the default recommended here).** The pending list still works. The manual "retry all" refuses with the existing "not configured" error. Owed grades are still retried when the student relaunches, and after the cutover the student function holds the key. A compromise of the admin function cannot post grades.
- **With the key.** Manual retry works, and the admin function can post grades with the team passkey as the only gate.

No code differs between the two; the choice is whether the admin function's secret contains `LTI_PRIVATE_KEY` and the grade host allowlist. If staff need manual retry, a cleaner route is to let the admin function ask the student function to retry (an invoke allowed only to the admin role). That is deferred until it is needed.

## 4. What this does not fix

- The admin sign-in is still **one shared team passkey** (an interim design, `authService.ts`). Separation limits what a compromise of the student side can reach; it does not make the passkey individual. Institutional sign-in for admin remains a launch item.
- The session token still travels in the redirect URL to the student app (existing design).
- Both functions still read the same DynamoDB tables. Narrowing each role to the tables it needs is possible later; it is not done here.

## 5. Alternatives considered

| Alternative | Why not |
|---|---|
| Separate hostname only, same function | Same secret, same role, same blast radius. It changes the browser origin and nothing else. |
| Amplify (or S3 and CloudFront) for the admin app | The admin app is a static page calling `/admin`. Hosting it elsewhere adds cross-origin setup without separating the API, which is where the sensitive routes are. |
| Keep one function, add a second admin secret | Helps token forgery, not the shared process, the shared role or the shared passkey. |

## 6. Deployment order

1. Merge the code. Existing deployment is unaffected until a new zip is built.
2. Create the admin secret `cap/prod/admin` (`ADMIN_JWT_SECRET`, `ADMIN_PASSKEY`, `OPENAI_API_KEY`) and a role that can read only it.
3. Create the admin function from the admin zip (same handler name), with its own environment, and an address for it.
4. Check sign-in and the pages on the new address.
5. Deploy the student zip (no admin app, no admin routes). Remove `ADMIN_PASSKEY` from `cap/prod/app`.
6. Sign-ins on the old combined address stop working at step 5: staff use the new address.

Details: `infra/lambda.md`, `infra/aws-setup.md`, `infra/secrets.md`.
