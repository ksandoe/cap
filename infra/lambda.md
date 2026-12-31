# AWS Lambda — Backend deployment

**Two Lambda functions from one codebase** (decided 2026-12-20, `docs/decisions/2026-12-admin-split.md`): the **student function** serves the Canvas launch, the student API and the student app; the **admin function** serves `/admin/*` and the admin app, with its own role, secrets and address. Before the split one function served everything; that function (`cap-demo-api`) becomes the student function. Until the admin function is deployed, nothing here has changed in production.

- **Runtime**: Node.js 24.x (`nodejs24.x`, confirmed 2026-12). The bundle target in `packages/backend/package.json` and the Node version in `.github/workflows/ci.yml` match it; change all three together.
- **Handler**: `bundle.handler` for both functions (each zip holds its own `bundle.js` at the root, see `aws-setup.md` §3b)
- **Memory**: 512 MB
- **Timeout**: 30 s (Anthropic API calls need headroom)
- **Environment variables**: plain Lambda environment variables, set on the function itself (Configuration → Environment variables). The code reads them from `process.env`; nothing is loaded from Secrets Manager yet. See "Environment variables" below.

## Route groups
**Student function** (`lambda/handler.ts`):

| Group      | Auth             | Consumer       |
|------------|------------------|----------------|
| /lti/*     | Canvas JWT       | Student App    |
| /.well-known/jwks.json | none (public key) | Canvas |
| /launch-code/exchange | none (the one-time code is the credential) | Student App |
| /session/* | Student JWT      | Student App    |
| /assessment/* | Student JWT   | Student App    |
| /recipe/:moduleId | Student JWT | Student App  |
| /sim/*, /test-activity/* | Student JWT | Student App |
| /img/:id, /health | none (public) | Both apps |

**Admin function** (`lambda/adminHandler.ts`):

| Group      | Auth             | Consumer       |
|------------|------------------|----------------|
| /admin/auth/config, /admin/auth/cognito (and /admin/auth/dev, local development only: 404 when deployed) | none (a Cognito ID token is verified) | Admin App |
| /admin/* (including /admin/recipe/*) | Admin JWT + an active account holding a listed role | Admin App |
| /img/:id, /health | none (public) | Admin App |

The admin token is signed with `ADMIN_JWT_SECRET`, carries the audience `cap-admin` and names a person (their email). Their roles (admin, instructor, researcher, author) are read from their account on every request, so a removed role or a disabled account stops working at once (`docs/decisions/2026-12-admin-roles.md`). A student token never passes on the admin function, and an admin token never passes on the student function. Recipe authoring was `/recipe`; it is now `/admin/recipe`.

## The admin function
- **Own secret**, `cap/prod/admin`: `ADMIN_JWT_SECRET`, `OPENAI_API_KEY` (recipe authoring calls the model). There is no admin passkey any more. Set `APP_SECRETS_ID=cap/prod/admin,cap/lti-dev` on it (the second secret is the Canvas key, for manual grade retry; see below). It does **not** need `SESSION_JWT_SECRET` or `LEARNER_KEY_SECRET`; if it holds them the start-up log says so.
- **Accounts and sign-in.** People sign in with Amazon Cognito (a hosted page) and the function checks the ID token itself. Needs the DynamoDB table `cap-admin-users` (partition key `email`, string; env `DYNAMODB_TABLE_ADMIN_USERS`, default `cap-admin-users`) and three settings on the function (not secrets): `COGNITO_USER_POOL_ID` (for example `us-east-1_AbCdEfGhI`), `COGNITO_CLIENT_ID` and `COGNITO_DOMAIN` (the `https://` sign-in domain). The function fetches the pool's public keys from `cognito-idp.<region>.amazonaws.com` (it needs outbound internet; no Cognito permission in its role). Without the three the function logs a warning at start-up and every sign-in answers 503 "not set up". **App client:** public (no client secret), authorization code grant only, scopes `openid` and `email`, callback `https://admin.opennote.org/admin-app/auth/callback`, sign-out `https://admin.opennote.org/admin-app/login` (add the `http://localhost:3002/...` callback only to test against a local app). **Pool:** self-sign-up off, email a verified attribute, users created by hand in the console, sign-in by Cognito's emailed one-time code (OTP; no password), no second factor required for now (it can be added later without code changes). Passwordless sign-in needs a pool plan and sign-in page that support it: use the same pool and sign-in settings you tested. A Cognito user with no CAP account gets nothing; roles live on the CAP account, never in Cognito. The student function does not touch any of this.
- **Refuses to start** without its own `ADMIN_JWT_SECRET`, or with one equal to `SESSION_JWT_SECRET`.
- **Manual grade retry** (`POST /admin/grades/retry-pending`) signs with the Canvas key, so the admin function **holds `LTI_PRIVATE_KEY`** (decided 2026-12-20, decision note §3). Set `APP_SECRETS_ID=cap/prod/admin,cap/lti-dev`, and set `LTI_CLIENT_ID`, `LTI_TOKEN_URL`, `LTI_KEY_ID` and `LTI_GRADE_HOST_ALLOWLIST` on it exactly as on the student function (they must match, or the retry posts to the wrong place or is refused). It does not need the launch settings. Without the allowlist every retry is refused with the reason `lineitem-host` before anything is sent (and counts as a failed attempt on each owed record); a missing key or token address fails the same way with a `config` reason.
- **Handler, runtime, memory and timeout** as above. Own role: Secrets Manager read of `cap/prod/admin` and `cap/lti-dev` only plus the DynamoDB tables it uses (including `cap-admin-users`) (all of the tables today: narrowing is a later step).
- **Address:** `admin.opennote.org` (decided 2026-12-20), its own API Gateway custom domain: a certificate for that name in ACM (in the API's region), a custom domain name and an API mapping to the admin function's API, and a CNAME at the DNS host (Namecheap) for the name and one for the certificate's validation. The student app is a different name, `coach.opennote.org`, on the student function. The admin address is not part of the Canvas or UCC registrations, and it needs no `ALLOWED_ORIGINS` or `FRONTEND_URL`: the admin app and its API are the same origin. `/` redirects to `/admin-app/`.
- Environment: the same table names and mode switches as the student function, minus the Canvas launch settings (`LTI_*`, `FRONTEND_URL`).

## The tool's public key address (for Canvas)
`GET /.well-known/jwks.json` serves CAP's **public** key, derived from `LTI_PRIVATE_KEY`, with the `kid` from `LTI_KEY_ID` (or the key's thumbprint if unset; `none` publishes no kid). Canvas can use it as a developer key's **Public JWK URL**, so it fetches our key from here instead of holding a pasted copy; rotating the key then needs no re-registration. The address is the API address plus that path, so it changes when the API moves to a custom domain, and the developer key must then be updated.
- Check it by opening the address in a browser: you should see one key with `kty`, `n`, `e`, `kid`, `alg` and `use` and nothing else. **503** means `LTI_PRIVATE_KEY` is missing or unreadable (deliberately not an empty key set, which made Canvas answer `KidNotFound`).
- Canvas caches what it fetches; wait about ten minutes after a change before retesting.

## Environment variables

**How they are managed today.**
- They are plain settings on the function, edited in the console. A change applies to the next request; no redeploy.
- Deploying code (`update-function-code`, see `aws-setup.md` §3b) never touches them.
- `aws lambda update-function-configuration --environment ...` **replaces the whole set**. Never use it to change one value: it would delete every variable you left out. Use the console, or send the complete merged set.
- Anyone who can open the function in the console can read them. That is acceptable for the demo, and is why the sensitive ones (below) should move to Secrets Manager before real students use it.
- Values never go in the repository, in a pull request, in chat, or in a ticket. Only the names are written down.

**The names, from what the code reads** (`.env.example` shows an example of each; the list changes, so check the code with `grep -rhoE "process\.env\.[A-Z_0-9]+" packages/backend/src | sort -u`):

| Group | Variables |
|---|---|
| Secrets Manager | `APP_SECRETS_ID`: the name or names (comma-separated) of the secrets to load (see below); unset means off |
| Mode switches | `USE_LOCAL_DB` (must be `false` here), `SAP_MODE`, `CANVAS_MODE`, `CREDLY_MODE`, `LLM_MODE`, `ENABLE_DEV_ROUTES` (`true` turns on the developer test harness, which starts sessions without Canvas: dev only, never set in production; pre-launch row 52), `NODE_ENV` (`production` on every deployed function; anything else also turns the test harness on), `ALLOWED_ORIGINS`, `CAP_MODE` (`test` makes every course a test course: anyone may map assignments, the lifecycle test activity works, testers can start over; unset means production; set it the same on both functions; never `test` where real courses run; see `docs/decisions/2026-12-test-mode.md`. It replaces `TEST_ACTIVITY`, which is no longer read) |
| DynamoDB tables | `DYNAMODB_TABLE_ADMIN_USERS` (admin function only), `DYNAMODB_TABLE_LTI_NONCES` (student function only; default `cap-lti-nonces`), `DYNAMODB_TABLE_ACTIVITY_BINDINGS` (both functions; default `cap-activity-bindings`), `DYNAMODB_TABLE_SURVEY_TICKETS` (student function only; default `cap-survey-tickets`), `DYNAMODB_TABLE_LAUNCH_CODES` (student function only; default `cap-launch-codes`), `DYNAMODB_TABLE_SESSIONS`, `_RECIPES`, `_RECIPE_DRAFTS`, `_SAP_POOL`, `_PARAMS`, `_MODULE_CONFIG`, `_EVALUATIONS`, `_ASSETS`, `_SIM_STATE` |
| Retention | `RECORD_EXPIRES_ON` (**student function**: the date student records expire, YYYY-MM-DD, end of that day UTC; 2027-12-31 for the Spring 2027 pilot. Applies to completion records, simulation state and evaluation records. Unset, invalid or past, the rolling timers below apply, evaluation records never expire, and every start logs `RECORD_EXPIRY_NOT_SET`, `_INVALID` or `_PAST`. Set the next term's date before this one passes; `config/retention.ts`), `COMPLETION_RECORD_TTL_DAYS` and `SIM_STATE_TTL_DAYS` (default 120 each; used only without a date), `SESSION_TTL_HOURS`, `SAVED_TTL_DAYS` |
| Canvas launch | `LTI_CLIENT_ID`, `LTI_REDIRECT_URI`, `LTI_OIDC_AUTH_URL`, `LTI_LANDING_PAGE`, `FRONTEND_URL`. `LTI_PLATFORM_URL` (the issuer), `LTI_PLATFORM_JWKS_URL` (Canvas's key set, https), `LTI_DEPLOYMENT_ID` and `LTI_CLIENT_ID` are **required by launch verification**: without any of them every launch is refused (503). Refusal reasons are listed in `docs/decisions/2026-12-launch-verification.md`. `LTI_DEFAULT_ACTIVITY_ID` is no longer read: an assignment's activity is chosen at its first launch (`docs/decisions/2026-12-activity-binding.md`) |
| Launch hand-off and framing | `FRAME_ANCESTORS` (student function: the origins allowed to frame it, space- or comma-separated, `https://host` each: the Canvas instance's address and any custom domain it is reached at. Unset sends no framing policy and logs `FRAME_ANCESTORS_NOT_SET` at start; production must set it. The admin function always refuses framing), `LAUNCH_CODE_TTL_SECONDS` (student function; how long a one-time launch code works, default 120, at most 600). See `docs/pre-launch-review-list.md` rows 3 and 6 |
| Real SAP | `SAP_WEBGUI_URL` (**student function**: the SAP WebGUI address the SAP activities frame; https only; unset, the activity shows "SAP is not connected yet"; an unusable value logs `SAP_WEBGUI_URL_INVALID`; never written in the repository; `docs/decisions/2027-01-sap-webgui-activities.md`), `DYNAMODB_TABLE_ANSWER_KEYS` (both functions; default `cap-answer-keys`) |
| Consent survey | `SURVEY_HOST_ALLOWLIST` (**both functions**: the hosts a survey address may use, comma-separated, for example the school's Qualtrics host; empty refuses every survey), `SURVEY_TICKET_TTL_DAYS` (default 30), `SURVEY_GRADE_WAIT_MS` (default 5000). `SURVEY_SERVICE_SECRET` is in `cap/prod/app` (below). See `docs/decisions/2026-12-survey-launch.md` §10 |
| AI model | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL`, `OPENAI_AUTH_STYLE`, `OPENAI_API_VERSION` |
| Aurora (only if used) | `AURORA_RESOURCE_ARN`, `AURORA_SECRET_ARN`, `AURORA_DATABASE`, `DATABASE_URL`. `AURORA_SECRET_ARN` points at a Secrets Manager secret, the one place Secrets Manager is used |

**The sensitive ones**: `OPENAI_API_KEY`, `LEARNER_KEY_SECRET`, `SESSION_JWT_SECRET`, `ADMIN_JWT_SECRET` (admin function only), `LTI_PRIVATE_KEY` (both functions), `SURVEY_SERVICE_SECRET` (student function only: Qualtrics sends it; at least 32 characters, or the survey endpoints answer 503), `SAP_CLIENT_SECRET` (and `DATABASE_URL` if it holds a password).
- `LEARNER_KEY_SECRET` derives each student's permanent ID. **Never change it once real students have launched**, or every student gets a new ID and loses their work.
- **Three of them have a public development default in the source**, used **only when running locally** (`USE_LOCAL_DB=true`). On a deployed function (`USE_LOCAL_DB` anything else) the code refuses a missing value or a value equal to the public default (`config/secrets.ts`, tested in `secrets.test.ts`):
  - `SESSION_JWT_SECRET` and `LEARNER_KEY_SECRET`: the function **refuses to start**, with an error in CloudWatch that names the variable (never a value). Before this check, a missing `SESSION_JWT_SECRET` meant every session token, admin ones included, was signed with a secret anyone could read.
  - `ADMIN_JWT_SECRET`: the admin function **refuses to start** without its own value (and one different from `SESSION_JWT_SECRET`). Sign-in also needs the three Cognito settings (above), or it answers 503 "not set up".
  Each must be its own long random value (32 or more characters; shorter ones start with a warning). The check cannot tell a random value from a placeholder, so look at the values in the console too. **If you deploy this code to a function that lacks these, it stops working until you set them.** Set them first.
- `OPENAI_API_KEY` and `SAP_CLIENT_SECRET` have no default: missing, the calls that need them fail.

## Secrets Manager: built, off until `APP_SECRETS_ID` is set
The code can load the sensitive values from Secrets Manager at start-up (`config/secretsManager.ts`, `lambda/bootstrap.ts`). They are split into **two secrets by who may read them**: `cap/prod/app` (the runtime secrets) and `cap/lti-dev` (only the dev Canvas private key). **It does nothing until the function has the variable `APP_SECRETS_ID`** (the secrets' names, comma-separated, which are not themselves secret). Until then the sensitive values are plain environment variables, as the table above says.

Setup, the permission the function's role needs, how to move the values one at a time, and how to roll back are in `infra/secrets.md`. Rules in short:
- Only these names can come from a secret: `SESSION_JWT_SECRET`, `LEARNER_KEY_SECRET`, `ADMIN_JWT_SECRET`, `OPENAI_API_KEY`, `SAP_CLIENT_SECRET`, `DATABASE_URL`, `LTI_PRIVATE_KEY`. Anything else in one is ignored, so a secret can never switch on `USE_LOCAL_DB` or repoint a table.
- A name may be in only one secret; the same name in two is applied from neither and logged.
- A variable already set on the function wins over a secret. Move values one at a time, then delete the variable.
- A secret that cannot be read or is malformed is skipped and logged as `[secrets] ERROR`; the site keeps running. The exception is `SESSION_JWT_SECRET` and `LEARNER_KEY_SECRET`: if either is still missing after loading, requests fail (and retry) until it is fixed, because those have public defaults in the source and must never be missing.
- Only names are logged, never values. Settings that are not secrets (table names, modes, retention) stay environment variables.
