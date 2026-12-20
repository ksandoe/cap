# Admin sign-in: individual accounts with roles, replacing the shared passkey

**Date:** 2026-12-20. Written by Claude for Kent. **Status:** decided by Kent on 2026-12-20 (roles admin, instructor, researcher, author; any person may hold one or more; email one-time code; admin is platform-only); built in the pull request that adds this note. **Not yet deployed.**

## 1. What was wrong

The admin app signed everyone in with one shared passkey and gave every signer the `admin` role, which every route accepted. Nobody was individually accountable (the "name" was typed into a box), a leaver could not be removed without rotating the key for everyone, and anyone with the passkey could read student transcripts, research data and authoring content. Row 39 of the pre-launch list called this out.

## 2. What was decided

1. **One account per person**, keyed by email, with `roles` (a non-empty list of `admin`, `instructor`, `researcher`, `author`) and an `active` flag. A person may hold any combination.
2. **Roles are separate; none implies another.** `admin` runs the platform: accounts, platform settings (the master rubric), SAP account pool, audit log, IRB settings, integration health, grade list and retry. It does **not**, by itself, reach instructor routes (student sessions, transcripts, retries, reviews, passing thresholds), researcher routes (research query, export, consent) or author routes (modules, recipes, AI drafting). A person who needs those holds those roles too. Why: research-data access should be limited to people the IRB approved, and holding the platform keys should not also mean reading student work.
3. **Sign-in is a six-digit code emailed to the person.** Valid for ten minutes, usable once, five tries, resend no more than once a minute. Only a keyed hash (HMAC with `ADMIN_JWT_SECRET`) is stored, on the person's own record, so a code can exist only for someone with an account. "Send me a code" answers identically whether or not the address has an account. The message contains a code and no link.
4. **Roles are read from the account on every request, not from the token.** The token names the person only (their email, as `sub` and `email`). Removing a role or disabling an account takes effect on the next request; no waiting for the token (8 hours) to expire. Cost: one small table read per admin request.
5. **The shared passkey is gone**: the login route, `ADMIN_PASSKEY`, the stored override and the "rotate passkey" page. A stale `ADMIN_PASSKEY` left in a secret is now ignored and named in a log line.
6. **Accounts are managed by admins**, in the admin app (Administration → Accounts & roles) or through `/admin/accounts`. The server refuses to disable, or remove the admin role from, the last active admin.
7. **The first admin is added directly in the table** by Devin (`infra/aws-setup.md`). No account is created from a file in the repository, so no real address is ever committed. Local development seeds synthetic `@cap.local` accounts only.
8. **Audit:** each code request, sign-in, failed sign-in (reason only, never the typed address), account creation and account change is logged with the person's email.

## 3. The route-to-roles table

Pinned by `packages/backend/src/tests/adminRoles.test.ts`, which also fails if a route is added without a row.

| Roles | Routes |
|---|---|
| any signed-in, active account | `GET /admin/me` |
| admin | `/admin/accounts`, `/admin/platform`, `/admin/sap-pool/*`, `/admin/audit-log/query`, `/admin/health`, `/admin/irb-config`, `/admin/grades/*` |
| instructor | `/admin/sessions/*` (list, export, transcript, grant-retry, review), `/admin/module-config` |
| instructor, researcher | `/admin/evaluations` (de-identified) |
| researcher | `/admin/research/*` |
| author | `/admin/authoring/*`, `/admin/recipe` (list, save, preview, versions) |
| author, instructor, researcher | `GET /admin/recipe/:moduleId`, `POST /admin/images` |

**A judgement call to confirm:** module passing thresholds (`/admin/module-config`) were open to instructor and admin. They are now instructor only, because the thresholds decide who passes; an admin who needs to change one can give themselves the instructor role (and that is audited).

## 4. Consequences

- **Kent and the other admins hold several roles.** Under the old model the passkey gave everything. Expect each person who used to rely on that to be given the roles they actually need.
- **New AWS pieces for the admin function:** a DynamoDB table `cap-admin-users` (partition key `email`), and Amazon SES to send the code (a verified sender identity). SES accounts start in a sandbox that can send only to verified addresses, which is enough for a team of this size if each address is verified; production access can be requested later. The student function needs none of this and its bundle contains none of it (tested).
- **The admin secret shrinks:** `cap/prod/admin` holds `ADMIN_JWT_SECRET` and `OPENAI_API_KEY` only.
- **Email is now the weakest link.** A person's access is as strong as their mailbox (campus mailboxes have their own second factor). There is no second factor of our own. Institutional single sign-on (or Cognito with an authenticator app) can replace the code step later without touching accounts, roles or routes: the account is still keyed by email.
- **A guard against abuse of the code step is account-level only:** five wrong tries cancel the pending code, and requests are limited to one a minute per account. Someone who knows an address could keep cancelling that person's code by guessing. For a team of this size that is a nuisance, not an exposure; API Gateway throttling per address is the next step if it ever happens.
- **Two admins changing the last two admin accounts at the same instant could race past the "last admin" check.** Recoverable by adding an admin in the table; not worth a transaction at this size.
- **Authoring drafts remain visible to all authors** (they were visible to everyone with the passkey). Each draft now records its author's email as `owner`, so per-author visibility can be added without a migration. Not done here.
- **Finding 33 and the Canvas key** (decision note `2026-12-admin-split.md` §3) are unchanged; the grade retry is now behind the admin role only, and a person must hold it individually.

## 5. Alternatives considered

| Alternative | Why not (yet) |
|---|---|
| Amazon Cognito with passwords and an authenticator app | A real second factor, but a new service, a hosted sign-in page to style, and a larger integration. Reasonable later; roles and accounts here do not block it. |
| Campus single sign-on | Needs an IT request and a wait; the shared passkey would have stayed meanwhile. Still the right long-term target. |
| Keep `admin` as "everything" | Simpler, but anyone given the platform role could read research and student data without holding those roles. |
| Roles inside the token | Revocation would wait for the token to expire (8 hours). |
| A table of one-time codes | Extra table and TTL handling; keeping the code on the person's record means nothing is stored for an unknown address. |

## 6. Deployment order (the admin function is not deployed yet, so the passkey never goes live on it)

1. Merge pull request 105 (the split), then this one.
2. Create the DynamoDB table `cap-admin-users` (partition key `email`, string; on demand) and verify the sender in SES (a domain on `opennote.org` needs three DKIM records at Namecheap; Kent adds them).
3. Create the admin secret `cap/prod/admin` (`ADMIN_JWT_SECRET`, `OPENAI_API_KEY`) and the role (secrets, the table, `ses:SendEmail` on the sender identity, the existing tables).
4. Create the admin function with `APP_SECRETS_ID`, `DYNAMODB_TABLE_ADMIN_USERS`, `EMAIL_FROM` and the grade client settings, behind its own API.
5. Give that API its address `admin.opennote.org` (certificate, API Gateway custom domain and mapping, two CNAME records at Namecheap; `infra/lambda.md`).
6. Add the first admin directly in the table (the command is in `infra/aws-setup.md`).
7. Sign in with a code, add the other people, and give each their roles.
8. Deploy the student zip and remove any `ADMIN_PASSKEY` left in `cap/prod/app`.

Details: `infra/lambda.md`, `infra/aws-setup.md`, `infra/secrets.md`.
