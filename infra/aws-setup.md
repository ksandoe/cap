# CAP Demo — AWS Setup Checklist

Durable-store migration for the deployed demo (`cap-demo-api` Lambda +
`gtdqd19poa` HTTP API). Everything below is scoped to `cap-*` resources;
the IAM policy for a deploy user is in `cap-deploy-policy.json`.

## 1. DynamoDB tables (durable sessions, recipes, SAP pool)

```bash
aws dynamodb create-table --table-name cap-sessions \
  --attribute-definitions AttributeName=sessionId,AttributeType=S \
                          AttributeName=canvasUuid,AttributeType=S \
                          AttributeName=moduleId,AttributeType=S \
  --key-schema AttributeName=sessionId,KeyType=HASH \
  --global-secondary-indexes 'IndexName=canvasUuid-moduleId-index,KeySchema=[{AttributeName=canvasUuid,KeyType=HASH},{AttributeName=moduleId,KeyType=RANGE}],Projection={ProjectionType=ALL}' \
  --billing-mode PAY_PER_REQUEST

aws dynamodb update-time-to-live --table-name cap-sessions \
  --time-to-live-specification Enabled=true,AttributeName=ttl

aws dynamodb create-table --table-name cap-recipes \
  --attribute-definitions AttributeName=moduleId,AttributeType=S \
                          AttributeName=version,AttributeType=N \
  --key-schema AttributeName=moduleId,KeyType=HASH AttributeName=version,KeyType=RANGE \
  --billing-mode PAY_PER_REQUEST

aws dynamodb create-table --table-name cap-sap-pool \
  --attribute-definitions AttributeName=sapUsername,AttributeType=S \
  --key-schema AttributeName=sapUsername,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST

# Per-account parameter values for guided-tool {key} placeholders.
# Item shape: { moduleId, sapUsername, values: { key: value } }
aws dynamodb create-table --table-name cap-params \
  --attribute-definitions AttributeName=moduleId,AttributeType=S \
                          AttributeName=sapUsername,AttributeType=S \
  --key-schema AttributeName=moduleId,KeyType=HASH AttributeName=sapUsername,KeyType=RANGE \
  --billing-mode PAY_PER_REQUEST

# Per-module passing thresholds (instructor-tunable).
# Item shape: { moduleId, overallMin, dimensionFloor, updatedAt, updatedBy }
aws dynamodb create-table --table-name cap-module-config \
  --attribute-definitions AttributeName=moduleId,AttributeType=S \
  --key-schema AttributeName=moduleId,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST

# De-identified evaluation records for research + threshold tuning.
# Item shape: { attemptId, moduleId, recipeVersion, attemptNumber,
#               evaluation, transcript, completedAt }
aws dynamodb create-table --table-name cap-evaluations \
  --attribute-definitions AttributeName=attemptId,AttributeType=S \
  --key-schema AttributeName=attemptId,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST

# Recipe image assets (screenshots embedded in rich text / instructions).
# Item shape: { assetId, moduleId?, contentType, data(base64), createdAt }
# Images are stored base64 and served via GET /assets/:id — keeps local dev
# identical to prod; the admin client downscales to ~280KB before upload.
aws dynamodb create-table --table-name cap-assets \
  --attribute-definitions AttributeName=assetId,AttributeType=S \
  --key-schema AttributeName=assetId,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST

# v3: server-side authoring drafts (wizard workspace). Item shape:
# { draftId, title, moduleId?, owner?, sections, data, sourceMaterials,
#   aiFields, createdAt, updatedAt, published? }
aws dynamodb create-table --table-name cap-recipe-drafts \
  --attribute-definitions AttributeName=draftId,AttributeType=S \
  --key-schema AttributeName=draftId,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST
```

## 2. Lambda role permissions

Attach to role `cap-demo-lambda-role` (or the cap-deploy policy covers
creating the inline policy):

- `dynamodb:GetItem|PutItem|UpdateItem|DeleteItem|Query|Scan` on
  `arn:aws:dynamodb:us-east-1:501517924477:table/cap-*`
- For Aurora Data API (optional, see §4): `rds-data:ExecuteStatement` on the
  cluster + `secretsmanager:GetSecretValue` on the DB secret

## 3. Seed + flip

> **First-time setup only.** The `update-function-configuration --environment` command below **replaces every environment variable on the function** with exactly the ones in the command. Run on a function that is already configured, it deletes everything left out (the Canvas launch settings, the learner secret, and others). To change a value on a live function, use the console (Configuration → Environment variables → Edit), or send the complete merged set. Redeploying code (§3b) never touches the variables. See `lambda.md`.

**Seeding one module on an already-configured deployment** (adding or refreshing a module, such as `sim-sales-process` or the `lifecycle-test` module in `docs/lifecycle-test-activity.md`). It writes only that module's recipe and module-config row, and touches no other table. Use an AWS profile that may write to the `cap-*` DynamoDB tables. The default profile on Devin's machine (`scorely-deploy`) has no DynamoDB permissions and fails; the `cap-deploy` profile works there. Check what the `AWS_PROFILE` you use can do before relying on it.

```bash
cd packages/backend
AWS_PROFILE=cap-deploy AWS_REGION=us-east-1 SEED_ONLY_MODULE=lifecycle-test \
  npx tsx scripts/seed-demo.ts
# prints "recipe <module> v1" (and "config <module>" if it has one), then "seed complete (module-only: <module>)"
```

A full seed (below) is for first-time setup. It does not write the `lifecycle-test` module.

```bash
cd packages/backend
DYNAMODB_TABLE_RECIPES=cap-recipes DYNAMODB_TABLE_SAP_POOL=cap-sap-pool \
DYNAMODB_TABLE_PARAMS=cap-params \
  npx tsx scripts/seed-demo.ts

aws lambda update-function-configuration --function-name cap-demo-api \
  --environment "Variables={USE_LOCAL_DB=false,DYNAMODB_TABLE_SESSIONS=cap-sessions,DYNAMODB_TABLE_RECIPES=cap-recipes,DYNAMODB_TABLE_SAP_POOL=cap-sap-pool,DYNAMODB_TABLE_PARAMS=cap-params,DYNAMODB_TABLE_MODULE_CONFIG=cap-module-config,DYNAMODB_TABLE_EVALUATIONS=cap-evaluations,DYNAMODB_TABLE_ASSETS=cap-assets,DYNAMODB_TABLE_RECIPE_DRAFTS=cap-recipe-drafts,AWS_REGION=us-east-1,LLM_MODE=openai,OPENAI_API_KEY=<key>,OPENAI_MODEL=gpt-4o-mini,SAP_MODE=stub,CANVAS_MODE=stub,CREDLY_MODE=stub,ENABLE_DEV_ROUTES=true,FRONTEND_URL=https://gtdqd19poa.execute-api.us-east-1.amazonaws.com,SESSION_JWT_SECRET=<secret>,SESSION_TTL_HOURS=24,SAVED_TTL_DAYS=7}"
```

## 3b. Deploy a new code bundle

There are two functions, each with its own zip (`docs/decisions/2026-12-admin-split.md`). Both use the handler `bundle.handler`.

```bash
rm -rf packages/backend/dist packages/backend/student.zip packages/backend/admin.zip   # so a failed build leaves nothing to upload
npm run package:lambda           # builds everything and stages the two folders below; stop here if it fails
cd packages/backend/dist/pkg-student && zip -r ../../student.zip . && cd -
cd packages/backend/dist/pkg-admin   && zip -r ../../admin.zip   . && cd -

# the student function (today's cap-demo-api)
aws lambda update-function-code --function-name cap-demo-api \
  --zip-file fileb://packages/backend/student.zip --publish --output none

# the admin function
aws lambda update-function-code --function-name <the admin function's name> \
  --zip-file fileb://packages/backend/admin.zip --publish --output none
```

**Check the new versions are new code.** A failed build must never reach `update-function-code`: on 2026-12-30 an `npm ci` that failed (a OneDrive file lock in `node_modules`) still let a chained deploy upload the previous zips, publishing student v25 and admin v8 as copies of v24 and v7. Deleting the old zips first (above) makes that impossible. After deploying, compare code hashes; the new version's must differ from the one before it:

```bash
aws lambda list-versions-by-function --function-name cap-demo-api \
  --query 'Versions[-2:].[Version,CodeSha256]' --output text
```

It needs `lambda:ListVersionsByFunction`. Keep the `--query`: the full output includes each version's environment variables.

`pkg-student` holds `bundle.js` and `public/student` only. `pkg-admin` holds `bundle.js` and `public/admin` only. Use `--output none`: the deploy output includes the function's environment variables.

**One-time: the launch nonce table** (before deploying launch verification; `docs/decisions/2026-12-launch-verification.md` §5): create the DynamoDB table `cap-lti-nonces` (partition key `nonce`, string; on demand) and turn on time to live with the attribute name `ttl`. The student function writes to it at each launch.

**One-time: the activity binding table** (before deploying A7; `docs/decisions/2026-12-activity-binding.md`): create the DynamoDB table `cap-activity-bindings` (partition key `platformKey`, string; sort key `linkKey`, string; on demand; no time to live). Both functions use it: the student function reads it and records assignments it has seen, the admin function lists and binds them.

**One-time: the survey ticket table** (before deploying the survey launch; `docs/decisions/2026-12-survey-launch.md` §10, `docs/work-packages/wp7-survey-launch.md` "Deploy steps"): create the DynamoDB table `cap-survey-tickets` (partition key `ticketHash`, string; on demand) and turn on time to live with the attribute name `ttl`. Only the student function uses it. It holds a hash of each survey ticket, never the ticket itself.

**One-time: the launch code table** (before deploying the one-time launch code; `docs/pre-launch-review-list.md` row 3): create the DynamoDB table `cap-launch-codes` (partition key `codeHash`, string; on demand) and turn on time to live with the attribute name `ttl`. Only the student function uses it. It holds a hash of each one-time code and the session's claims for two minutes, never a code or a token. **Without this table every launch fails**, so create it before deploying.

**One-time: the SAP activities** (before deploying the WebGUI frame and checkpoints; `docs/decisions/2027-01-sap-webgui-activities.md`):
1. Create the DynamoDB table `cap-answer-keys` (partition key `moduleId`, string; on demand; no time to live). Both functions read it. **Without it, the Activities page and every checkpoint fail.**
2. Set `SAP_WEBGUI_URL` on the student function in the console (the WebGUI's https address; not written here).
3. After deploying, with Kent's go-ahead, seed the five placeholders: `SEED_ONLY_MODULE=sap-navigation,sap-sales-process,sap-shipping-process,sap-billing-process,sap-integrated-fulfillment npx tsx scripts/seed-demo.ts` from `packages/backend`, with the table variables set as in §3. It writes their modules, activity rows and placeholder answers, and never replaces an answer key that exists.
4. Real answers are written by hand, never committed: `aws dynamodb put-item --table-name cap-answer-keys --item file://answers.json` from a file kept outside the repository, or in the console.
5. Kent retires the simulator activities on the Activities page, if they should no longer be offered.

**One-time: time to live on the student-record tables** (before deploying the fixed record expiry; `docs/pre-launch-review-list.md` row 15): check that time to live is on, with the attribute name `ttl`, for `cap-completions`, `cap-sim-state` and `cap-evaluations` (DynamoDB console → table → Additional settings → Time to live). `cap-evaluations` was created without it. Then set `RECORD_EXPIRES_ON` on the student function, and CloudWatch log retention to 180 days for both functions' log groups. *Done on dev, 2026-12-30 (Kent); repeat for production.* (CloudWatch console → Logs → Log groups → `/aws/lambda/<function>` → Actions → Edit retention setting → 6 months.)

**One-time: creating the admin function** (Kent or Devin; details in `infra/lambda.md` "The admin function" and `infra/secrets.md`): create the DynamoDB table `cap-admin-users` (partition key `email`, string; on demand); in Amazon Cognito, add the admin app as a public app client (no secret; authorization code grant; scopes `openid` and `email`; callback and sign-out addresses on `admin.opennote.org`; exact values in `infra/lambda.md`) with self-sign-up off, and create each person's user by hand; create the secret `cap/prod/admin` (`ADMIN_JWT_SECRET`, `OPENAI_API_KEY`); create a role that may read only that secret and `cap/lti-dev` (the Canvas key, for manual grade retry) use the tables (including `cap-admin-users`); create the function from `admin.zip` (handler `bundle.handler`, same runtime, memory and timeout); set `APP_SECRETS_ID=cap/prod/admin,cap/lti-dev`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_DOMAIN`, `DYNAMODB_TABLE_ADMIN_USERS=cap-admin-users`, the other table names and mode switches, and the grade client's settings (`LTI_CLIENT_ID`, `LTI_TOKEN_URL`, `LTI_KEY_ID`, `LTI_GRADE_HOST_ALLOWLIST`, the same values as the student function); add an API Gateway and a custom domain for it; add the **first admin** directly in the table (below); sign in through Cognito and check that the grade list opens; then add the other people and their roles in the admin app (Administration → Accounts & roles). Only then deploy the new student zip and remove any `ADMIN_PASSKEY` left in `cap/prod/app`.

**Adding the first admin** (Devin, once; the address is the person's own, typed here and never committed). Run it with your own AWS sign-in, in the region of the tables:

```powershell
aws dynamodb put-item --table-name cap-admin-users --condition-expression "attribute_not_exists(email)" --item '{"email":{"S":"name@example.org"},"roles":{"L":[{"S":"admin"},{"S":"instructor"},{"S":"researcher"},{"S":"author"}]},"active":{"BOOL":true},"createdAt":{"S":"2026-12-20T00:00:00.000Z"},"createdBy":{"S":"bootstrap"}}'
```

The address must be lower case. The same command, with `active` set to true and the roles list restored, is the break-glass if everyone is locked out (use `update-item` if the record exists). Everyone after the first is added in the admin app.

Note: PDF source-material extraction uses `unpdf` precisely because it
bundles with no external worker file — do not swap back to `pdf-parse`
v2, which tries to load `pdf.worker.mjs` from disk and fails in Lambda.

## 4. Aurora Data API (durable recipes/config — optional for the demo)

Aurora holds authored recipes, module config, audit log — the persistent,
non-PII store. Sessions stay in DynamoDB by design (FERPA: no identifying
session data in Aurora).

1. Console → RDS → cluster `database-1` → Modify → enable **Data API**
   (or `rds:ModifyDBCluster` with `EnableHttpEndpoint=true`)
2. Secrets Manager → create secret `cap/aurora-credentials`
   (`{"username": "...", "password": "..."}`)
3. Lambda env: `AURORA_CLUSTER_ARN`, `AURORA_SECRET_ARN`,
   `AURORA_DB_NAME` — `auroraDb.ts` activates automatically

Note: VPC attachment is the alternative path, but it breaks outbound
calls to OpenAI unless a NAT gateway exists — Data API avoids that.
