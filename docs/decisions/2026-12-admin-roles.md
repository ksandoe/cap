# Admin sign-in: individual accounts with roles, replacing the shared passkey

**Date:** 2026-12-20. Written by Claude for Kent. **Status:** decided by Kent on 2026-12-20 (roles admin, instructor, researcher, author; any person may hold one or more; admin is platform-only). Sign-in was first built as an emailed code through Amazon SES; on 2026-12-20 Kent found SES hard to enable and has Amazon Cognito working, so Kent chose Cognito (people created by hand in the Cognito console) and the SES version was removed before merge. Built in the pull request that adds this note. **Deployed** (the student and admin functions are live; the admin app is at `admin.opennote.org`; Kent signed in through Cognito end to end, which proved the token check against the real pool).

## 1. What was wrong

The admin app signed everyone in with one shared passkey and gave every signer the `admin` role, which every route accepted. Nobody was individually accountable (the "name" was typed into a box), a leaver could not be removed without rotating the key for everyone, and anyone with the passkey could read student transcripts, research data and authoring content. Row 39 of the pre-launch list called this out.

## 2. What was decided

1. **One account per person**, keyed by email, with `roles` (a non-empty list of `admin`, `instructor`, `researcher`, `author`) and an `active` flag. A person may hold any combination.
2. **Roles are separate; none implies another.** `admin` runs the platform: accounts, platform settings (the master rubric), SAP account pool, audit log, IRB settings, integration health, grade list and retry. It does **not**, by itself, reach instructor routes (student sessions, transcripts, retries, reviews, passing thresholds), researcher routes (research query, export, consent) or author routes (modules, recipes, AI drafting). A person who needs those holds those roles too. Why: research-data access should be limited to people the IRB approved, and holding the platform keys should not also mean reading student work.
3. **Cognito proves who the person is; the CAP account decides what they may do.** The person signs in on Cognito's hosted page (authorization code with PKCE, a public app client with no secret) and comes back to the admin app with an ID token. The admin function verifies that token itself (signature against the user pool's published keys, RS256 only, issuer, app client, `token_use` "id", unexpired, verified email) and then looks the email up in `cap-admin-users`. No account, or a disabled one, gets nothing (403 `NO_ACCOUNT` / `ACCOUNT_INACTIVE`); an active one gets CAP's own admin token (item 4). Cognito users are created **by hand** in the Cognito console (self-sign-up off), and Cognito never decides a role. The browser's opinion of the token is not trusted: it only carries the token to the server.
4. **Roles are read from the account on every request, not from the token.** The token names the person only (their email, as `sub` and `email`). Removing a role or disabling an account takes effect on the next request; no waiting for the token (8 hours) to expire. Cost: one small table read per admin request.
5. **The shared passkey is gone**: the login route, `ADMIN_PASSKEY`, the stored override and the "rotate passkey" page. A stale `ADMIN_PASSKEY` left in a secret is now ignored and named in a log line.
6. **Accounts are managed by admins**, in the admin app (Administration → Accounts & roles) or through `/admin/accounts`. The server refuses to disable, or remove the admin role from, the last active admin.
7. **The first admin is added directly in the table** by Devin (`infra/aws-setup.md`). No account is created from a file in the repository, so no real address is ever committed. Local development seeds synthetic `@cap.local` accounts only.
8. **Audit:** each sign-in, failed sign-in (reason only: no account, disabled, or an unverifiable token; never the token or a typed address), account creation and account change is logged with the person's email.
9. **Local development** has no Cognito. The server offers a "choose a seeded person" sign-in (`POST /admin/auth/dev`) only when it runs against the local store (`USE_LOCAL_DB=true`); anywhere else that route answers 404 (tested).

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
- **New AWS pieces for the admin function:** a DynamoDB table `cap-admin-users` (partition key `email`), and an Amazon Cognito user pool with a public app client (settings in §6). The admin function reads Cognito's public key set over the internet and needs no Cognito permission in its role. The student function needs none of this and its bundle contains none of it (tested).
- **The admin secret shrinks:** `cap/prod/admin` holds `ADMIN_JWT_SECRET` and `OPENAI_API_KEY` only.
- **Sign-in strength is whatever the user pool requires.** The pool uses Cognito's **emailed one-time code (OTP)** as the sign-in, as Kent has working; there is no password. **Kent decided (2026-12-20) not to require a second factor for now, maybe later**: it is a user-pool setting and turning it on needs no code change. Until then a person's access is as strong as their mailbox. CAP only needs the token's email to be marked verified, which an emailed-code sign-in provides. A person with a Cognito sign-in and no CAP account gets nothing, so adding someone to the pool is harmless until an admin adds their account; likewise disabling the CAP account locks them out at once even if the pool still knows them. Institutional single sign-on can still replace Cognito later without touching accounts, roles or routes: the account is keyed by email.
- **Rate limiting of sign-in attempts is Cognito's**, not ours. CAP's endpoint only accepts a token Cognito signed.
- **Signing out** ends the Cognito sign-in too (its `/logout`), so the next person on a shared computer is asked; this needs the sign-out address registered on the app client.
- **Two admins changing the last two admin accounts at the same instant could race past the "last admin" check.** Recoverable by adding an admin in the table; not worth a transaction at this size.
- **Authoring drafts remain visible to all authors** (they were visible to everyone with the passkey). Each draft now records its author's email as `owner`, so per-author visibility can be added without a migration. Not done here.
- **Finding 33 and the Canvas key** (decision note `2026-12-admin-split.md` §3) are unchanged; the grade retry is now behind the admin role only, and a person must hold it individually.

## 5. Alternatives considered

| Alternative | Why not (yet) |
|---|---|
| Emailed one-time codes through Amazon SES (built first, then removed) | SES is hard to enable (sandbox, verified sender, DKIM records), and mail was the only factor. Cognito already works for Kent and can add MFA later without code changes. |
| Campus single sign-on | Needs an IT request and a wait; the shared passkey would have stayed meanwhile. Still the right long-term target. |
| Keep `admin` as "everything" | Simpler, but anyone given the platform role could read research and student data without holding those roles. |
| Roles inside the token | Revocation would wait for the token to expire (8 hours). |
| Cognito users self-sign-up, or the roles kept in Cognito groups | Self-sign-up would let anyone create a Cognito identity (harmless here, but noise), and groups would split the roles between two systems. The account table stays the one place roles live. |

## 6. Deployment order (followed; the passkey never went live on the admin function)

1. Merge pull request 105 (the split), then this one.
2. Create the DynamoDB table `cap-admin-users` (partition key `email`, string; on demand).
3. In Cognito, on the user pool and a **public app client** (no client secret): authorization code grant, scopes `openid` and `email`, callback URL `https://admin.opennote.org/admin-app/auth/callback` (add `http://localhost:3002/admin-app/auth/callback` only if someone will test against it), sign-out URL `https://admin.opennote.org/admin-app/login`, self-sign-up off, email as a verified attribute. MFA is not required for now (pre-launch row 42). Create each person's Cognito user by hand.
4. Create the admin secret `cap/prod/admin` (`ADMIN_JWT_SECRET`, `OPENAI_API_KEY`) and the role (secrets, the table, the existing tables).
5. Create the admin function with `APP_SECRETS_ID`, `DYNAMODB_TABLE_ADMIN_USERS`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_DOMAIN` (the `https://` sign-in domain) and the grade client settings, behind its own API.
6. Give that API its address `admin.opennote.org` (certificate, API Gateway custom domain and mapping, two CNAME records at Namecheap; `infra/lambda.md`).
7. Add the first admin directly in the table (the command is in `infra/aws-setup.md`), using the same address as that person's Cognito user.
8. Sign in through Cognito, add the other people on the Accounts page, and give each their roles.
9. Deploy the student zip and remove any `ADMIN_PASSKEY` left in `cap/prod/app`.

Details: `infra/lambda.md`, `infra/aws-setup.md`, `infra/secrets.md`.
