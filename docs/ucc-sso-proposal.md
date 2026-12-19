# Proposal for UCC: signing students in to the SAP exercise without passwords

**Draft for Kent to edit and send. Written for UCC's technical and security reviewers.** Contains no hostnames, keys or student data. Fill in the bracketed items before sending.

**From:** Kent Sandoe, Chico State (MINS 301 Sales Process pilot, Spring 2027) **To:** [UCC technical contact] **Date:** [date]

## What we would like to do

Students in the pilot do a hands-on exercise in the SAP WebGUI, then reflect on it in our web application (CAP). Today they sign in with a pool account (`learn-000` to `learn-999`) and a preset password, and many forget which account is theirs or what the password is. We would like CAP to sign them in to their pool account, so they never type or remember a password.

## How it would work

1. A student opens the exercise from Canvas. CAP verifies the Canvas launch and finds the pool account assigned to that student for the semester.
2. CAP sends a **signed SAML 2.0 assertion** to your SAP system. The WebGUI opens already signed in as that pool account.
3. Your SAP system accepts it because it trusts CAP's signing certificate. The assertion's name is the SAP user name, so nothing needs mapping on your side.

## What the assertion carries

The pool account name (for example `learn-137`), and nothing else. No student name, email, campus ID or Canvas identifier. Your system never learns who the student is. The assertion is short-lived, has a unique ID, is addressed to your system only, and is signed with a dedicated key used for nothing else.

## What we do to keep it safe

- CAP issues an assertion only to a student with a verified, authenticated Canvas session, and only for an exercise that needs live SAP.
- Every issuance is logged (the account and the time, never the assertion). Issuing is rate-limited and we can switch it off at once.
- The signing key lives in a managed secrets store, separate from our other keys, and can be rotated when you ask.
- CAP keeps the student-to-account pairing for the semester only, and deletes it when you reset the instance. It holds no passwords.
- Roles and what each pool account can do are unchanged.

## What we would ask of UCC

- **A single question:** does S/4HANA 2023 FPS03 support SAML 2.0 sign-in to the WebGUI, as we assume?
- **A request:** that, if you approve, the SAML trust (our metadata and signing certificate) be part of your per-semester provisioning, so it carries into each new instance without a separate request. If that is not possible, we will request it once each semester.
- **Your security review, on your timeline.** We will answer whatever you need from us.
- **Account passwords:** we hope faculty can give each pool account a random, unknown password at the start of the semester, so that the signed-in path is the only way in. That is within faculty's existing management of the pool, if their authorisation allows it. We raise it for your awareness; we are not asking you to do it.

## If this is not approved

Nothing changes for you. We would show each student their account and initial password inside CAP instead (supplied by faculty, stored encrypted, shown only to the assigned student, deleted at semester end). The only item we would ask of you in that case is the framing allowance we have already requested, which is optional.

## Timing

We would like to test against the test instance you have offered, with synthetic users, before the Spring 2027 pilot. CAP's identity provider will have a stable public address on our own domain by then, which is what you would register. We will not ask you to register a temporary address.

[Contact name, email]
