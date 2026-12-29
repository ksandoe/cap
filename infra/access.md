# Who can see what in AWS

Written 2026-12. It records decisions and gives the exact policies, so access is granted the same way each time. People change; the principle does not: **give each person the smallest access that lets them do their part**, and give it to their own sign-in, never a shared one.

| Who | Can | Cannot |
|---|---|---|
| **Kent** (owner) | Creates the secret and the policies in the console. | His own command-line profile could not read the function's logs when last tried; confirm what it can do before relying on it. |
| **Devin** (deploys) | Deploy the code (`update-function-code`), read the function's configuration (variable **names**, version, runtime) and the function's logs. | Read the DynamoDB tables (no permission, found 2026-11). Should not print variable values. |
| **The function** (its execution role) | Read and write its DynamoDB tables; **read the two Secrets Manager secrets** (`cap/prod/app` and `cap/lti-dev`, see `secrets.md`); write its own logs. | Anything else. |
| **Aliyah** (orchestration, testing) | **Read the function's logs** and **read the one small secret `cap/lti-dev`** (the dev Canvas key), both read-only; **deploy new code to the dev function** (`update-function-code` and publish, nothing else), from 2026-11-29 (policies below); run the app locally; work in the repository. | Read `cap/prod/app` directly. Change either secret. Change the function's **settings** (variables, role, memory). Read the DynamoDB tables. Deploy to any other function, including a future production one. |

## Why the secrets are split
One secret is one permission boundary: whoever can read any of it reads all of it. The runtime secrets (the session signing secret, the learner-key secret, the admin token secret, the model key) together are control over production identity, and only the function and its owners should read them. The Canvas key is different: grade return is Aliyah's work, and she needs the **dev** key to test against the dev Canvas instance. So the values are split (`secrets.md`):

- **`cap/prod/app`**: the runtime secrets. The function's role, Kent and Devin.
- **`cap/lti-dev`**: the dev Canvas private key only. The function's role and Aliyah, read-only.

The production Canvas key will be its own secret that Aliyah does not read.

**What Aliyah's access is, and is not.** It is read-only and on her own sign-in, so every read is logged under her name. It lets her run the app locally with the loader and `APP_SECRETS_ID=cap/lti-dev`, which puts the key in memory without ever writing it to a file. The secret and log access cannot change anything. The deploy access is described in its own section below, including the one thing it does allow that its name does not suggest. A dev key is also the least damaging key to share: it only works against the dev Canvas instance. Tests still use a throwaway key pair (`wp6` task B4); the real key is for checking against the real dev Canvas.

## Read-only access to the Canvas key secret
Attach this inline policy to the developer's own sign-in. Replace `<ACCOUNT_ID>`; `-??????` matches the six random characters AWS adds to a secret's ARN, so it cannot match any other secret.
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadCanvasDevKeyOnly",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:us-east-1:<ACCOUNT_ID>:secret:cap/lti-dev-??????"
    }
  ]
}
```
She must not be given `secretsmanager:*`, a wildcard resource, or `cap/prod/app`. If the secret uses a customer-managed encryption key, she also needs `kms:Decrypt` on that key only. Revoke by removing the policy.

## Read-only log access for a developer
Give the person their own sign-in (an IAM user with MFA, or SSO if the account uses it) and attach this inline policy. Replace `<ACCOUNT_ID>`; the log group name is `/aws/lambda/<function name>`.
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadCapFunctionLogs",
      "Effect": "Allow",
      "Action": ["logs:DescribeLogStreams", "logs:GetLogEvents", "logs:FilterLogEvents"],
      "Resource": [
        "arn:aws:logs:us-east-1:<ACCOUNT_ID>:log-group:/aws/lambda/cap-demo-api",
        "arn:aws:logs:us-east-1:<ACCOUNT_ID>:log-group:/aws/lambda/cap-demo-api:*"
      ]
    },
    {
      "Sid": "FindTheLogGroup",
      "Effect": "Allow",
      "Action": "logs:DescribeLogGroups",
      "Resource": "*"
    }
  ]
}
```
It cannot change or delete anything. Revoke it by removing the policy or the user.

## Code-deploy access for a developer (the dev function only)
Granted to Aliyah on 2026-11-29 so that grade-return work can be tried against the dev Canvas many times a day without waiting for someone else to deploy (there is only one Canvas key, so the one shared dev function is where it runs). **David agreed.** Attach this inline policy to the developer's own sign-in. Replace `<ACCOUNT_ID>`.
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DeployCodeToDevFunctionOnly",
      "Effect": "Allow",
      "Action": ["lambda:UpdateFunctionCode", "lambda:PublishVersion"],
      "Resource": "arn:aws:lambda:us-east-1:<ACCOUNT_ID>:function:cap-demo-api"
    }
  ]
}
```
What this is and is not:
- **It is code only.** It does not include `lambda:UpdateFunctionConfiguration`, so she cannot change the variables, the role, memory, the timeout or the switches (`CAP_MODE`, `CANVAS_MODE`). Those stay in the console with Kent.
- **It is also, in effect, the function's own access.** Code she deploys runs with the function's role, which can read `cap/prod/app`. So this grant means she could make the function read and show those secrets. That is the trade-off David accepted, and it is acceptable only because this is the **dev** deployment: no real student has launched, the model spend is capped, and every value in `cap/prod/app` can be rotated. **Before any real student launches:** rotate the secrets in `cap/prod/app`, and give production its own function, role, Canvas key and secrets, on which she has **no** deploy permission. Do not reuse the dev function for production.
- **Her deploys are logged** under her own name (CloudTrail), as are her secret reads.
- **Deliberately not granted: `lambda:GetFunction` and `lambda:GetFunctionConfiguration`.** They return the function's settings, including the values of its environment variables. For the same reason, the **output of `update-function-code` contains the function's variables too**. So she deploys with `--output none` (or `--query Version --output text`), never shows or pastes the full response, and does not use `aws lambda wait` (it needs `GetFunctionConfiguration`): after a deploy, wait about ten seconds and check the logs. **Before granting this, check in the Lambda console that no sensitive value is still a plain environment variable** (`SESSION_JWT_SECRET`, `LEARNER_KEY_SECRET`, `OPENAI_API_KEY`, `SAP_CLIENT_SECRET`, `DATABASE_URL`, `LTI_PRIVATE_KEY`): they should all come from Secrets Manager (`secrets.md`).
- **Rules between deployers** (also in the work package): while the function is in test mode she owns deploys; she deploys a branch rebased on main; Devin and Kent tell her before deploying anything; if she leaves it broken she says so.
- Revoke by removing the policy.

## Creating a developer's sign-in
An IAM user of their own, with MFA, so that every action is logged under their name and Kent never holds their password or access key. (If the account uses IAM Identity Center, use that instead and skip the access key steps.)
1. IAM, Users, Create user, for example `aliyah-cap-dev`. Tick "Provide user access to the AWS Management Console", "I want to create an IAM user", an auto-generated password, and **"User must create a new password at next sign-in"**. Attach **no** managed policies.
2. Add four inline policies to the user: the secret-read policy and the log-read policy above, the deploy policy in the section above, and this one, which lets the person manage **only their own** password, access key and MFA setup (replace `<ACCOUNT_ID>`). AWS lets a user's inline policies total only **2,048 characters** (whitespace not counted); these four use about 1,660, so there is little room. If more is needed, attach customer-managed policies instead. It follows AWS's own "manage your own credentials" pattern; if the console's MFA setup page reports a missing permission, read the error and add exactly that action, nothing broader:
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ManageOwnPasswordKeyAndMfaAssignment",
      "Effect": "Allow",
      "Action": [
        "iam:ChangePassword", "iam:GetUser",
        "iam:CreateAccessKey", "iam:DeleteAccessKey", "iam:ListAccessKeys", "iam:UpdateAccessKey",
        "iam:EnableMFADevice", "iam:DeactivateMFADevice", "iam:ListMFADevices", "iam:ResyncMFADevice"
      ],
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:user/${aws:username}"
    },
    {
      "Sid": "CreateOwnVirtualMfaDevice",
      "Effect": "Allow",
      "Action": "iam:CreateVirtualMFADevice",
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:mfa/*"
    },
    {
      "Sid": "DeleteOwnVirtualMfaDevice",
      "Effect": "Allow",
      "Action": "iam:DeleteVirtualMFADevice",
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:mfa/${aws:username}"
    },
    {
      "Sid": "SeeMfaSetupPages",
      "Effect": "Allow",
      "Action": ["iam:ListVirtualMFADevices", "iam:GetAccountPasswordPolicy"],
      "Resource": "*"
    }
  ]
}
```
3. Give the person the **sign-in address and the one-time password** by a private route (not email together with the username in the same message, never chat). They sign in, choose a new password, **add an MFA device** (Security credentials), and **create their own access key** for the command line. The secret key is shown once, to them only. It goes into their own AWS configuration (`aws configure --profile cap-aliyah`, region `us-east-1`), never into the repository, a file in it, or a chat.
4. **Check the access works, and stops where it should** (the person runs these; none prints a secret):
   - `aws sts get-caller-identity --profile cap-aliyah` shows their own user.
   - `aws logs filter-log-events --log-group-name /aws/lambda/cap-demo-api --limit 3 --profile cap-aliyah` returns log events.
   - `aws secretsmanager get-secret-value --secret-id cap/lti-dev --query Name --output text --profile cap-aliyah` prints `cap/lti-dev` (and nothing else).
   - `aws secretsmanager get-secret-value --secret-id cap/prod/app --query Name --output text --profile cap-aliyah` must **fail with AccessDenied**.
   - `aws lambda get-function-configuration --function-name cap-demo-api --profile cap-aliyah` must **fail with AccessDenied**.
   - A first real deploy, run as `aws lambda update-function-code ... --publish --output none --profile cap-aliyah`, succeeds (ask Devin or Kent to be around for it).
5. Record it in the table above and tell David (he reviews identity and privacy changes). To remove access, delete the user (deactivate and delete the access key first).

## What the logs contain
- Each request's **method and path**. Never the query string. Session tokens no longer travel in addresses at all: a launch carries a one-time code that works once, for two minutes (`docs/pre-launch-review-list.md` row 3). The path of a `/session/:id` call contains the session ID.
- **Event names with the session ID** that goes with them (for example `SESSION_CREATED`), module IDs, and error text.
- **No secrets**: the loader and the secret checks log names only, never values.
- Session IDs are random identifiers, not credentials. They are still worth treating as sensitive, because the session routes do not yet check that the ID in an address belongs to the caller's token (on the hardening list). Anyone who can read the logs can see IDs, so keep log access to people who need it.
- Do not paste log lines into a chat without replacing IDs and addresses with placeholders.

## Reviewing access
David reviews identity and privacy changes. Tell him when access is granted or removed, and keep the table above current.
