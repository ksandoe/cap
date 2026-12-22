# Decision (proposed): CAP signs students in to SAP with issued SAML assertions for pool accounts (plan B), with issued credentials as the fallback (plan A)

**Date:** 2026-12-19. Written by Claude for Kent. **Status: proposed.** Kent agreed to plan B with plan A as the fallback on 2026-12-19. Not yet reviewed by UCC or David. **Updated 2026-12-21:** UCC confirmed SAML 2.0 support and is setting up a test client; CAP's test metadata was sent (§9).
**Builds on:** `docs/cap-integration-design.md` §5 (the earlier plan was issued accounts with SSO as an "upside only", because SSO was not expected on 2026-11-07; UCC's technical team has since offered to help) and `docs/decisions/2026-11-launch-and-grade-return.md` (launch verification, completion record).
**Scope:** the live-SAP exercises (the hunt and the workbook exercise). The sales-process simulations do not use live SAP.

## 1. The problem

Each semester UCC provisions an SAP instance with about 1,000 pool accounts (`learn-000` to `learn-999`) and a preset initial password for each. Faculty have assigned the accounts to students, and students forget their passwords. CAP deliberately holds no name, email or campus ID, so it already plans to keep a pseudonymous mapping from learner key to account (`cap-integration-design.md` §5).

Three problems are easy to tangle: **which account is mine** (CAP's mapping answers it), **how I prove it is me** (the password; SSO would remove it), and **how I get from CAP to SAP** (a popup today; a frame if UCC allows it, see `docs/ucc-framing-request.md`). The aim is that students never type or remember a password. It does not require students to sign in to SAP as themselves.

## 2. Known facts (from Kent, 2026-12-19)

- Students use the **SAP WebGUI** in the browser.
- The system is **SAP S/4HANA 2023, Feature Package Stack 3, on ABAP Platform 2023**. My understanding, to be confirmed by UCC, is that this release can act as a SAML 2.0 service provider for web access.
- UCC provisions a **new instance each semester** with the pool accounts and preset passwords.
- UCC has said it will provide a **test instance**. The date is not known.
- UCC is affiliated with Chico State but independent. **Its own team conducts the security review.**
- **UCC's model (Kent, 2026-12-19):** UCC stays out of user management. Its only recurring task is provisioning the instance once per semester. Faculty manage the pool of users themselves: allocating accounts, resetting passwords. UCC keeps the system secure by limiting what users can do through roles.
- **UCC will trust CAP's identity provider pending its security review** (Kent).
- Not yet known: whether the SAML trust can be part of UCC's per-semester provisioning, what administrative rights faculty hold on the instance (for example to change passwords in bulk), and what the security review needs and how long it takes.

## 3. Proposed design (plan B)

1. A student launches from Canvas. CAP verifies the launch (task A1) and recognises the learner by the pseudonymous learner key.
2. CAP allocates a pool account on first need (first in, first out) and stores the pairing for the semester.
3. When the student opens the SAP exercise, CAP sends a **signed SAML 2.0 assertion naming only the account** (for example `learn-137`) to UCC's SAP, and the WebGUI opens already signed in. Whether the flow is started by CAP or by SAP is a UCC configuration choice; both are possible.
4. SAP trusts CAP's signing certificate and maps the assertion's name directly to the SAP user.

**What the assertion carries and does not.** The account ID only. No name, email, campus ID or Canvas identifier. SAP never learns who the student is, which keeps CAP's pseudonymous position. The assertion is short-lived, valid for one use, and addressed to UCC's SAP only. It is signed with a **dedicated signing key**, not the Canvas key, held in Secrets Manager.

**What CAP needs.**
- Launch verification (A1) first. See section 5.
- An allocation table, learner key to account, persistent for the semester and purged when UCC resets the instance. It is pseudonymous but persistent, so David reviews it against CAP's FERPA position.
- An issuing endpoint that requires an authenticated CAP session for an activity that needs live SAP, with an audit event for each issuance (never the assertion itself), a rate limit, and a switch to turn issuing off.
- A **stable public address** for CAP's identity provider (its entity ID and certificate address). UCC will register it, so it should not be the API Gateway address. This makes the custom domain (see the domain plan) a prerequisite, not an extra.

**Who does what, under UCC's model.**
- **UCC, once per semester, as part of provisioning:** configure the instance as a SAML 2.0 service provider that trusts CAP's metadata and signing certificate. This is a system-level setting, so it belongs to UCC's technical team, not to faculty. The key question is whether it can be part of the provisioning template, so it does not need a separate request each semester.
- **Faculty, as they do today:** allocate and manage the pool accounts. The assertion's name is the SAP user name, so no mapping table is needed in SAP. If faculty hold the authorisation, they can also give every pool account a random, unknown password at the start of the semester, so that only the signed-in path works. That closes a gap that exists today: the preset passwords are known to faculty and may follow a pattern, so a student could sign in as another student's account.
- **Roles are unchanged.** UCC's security rests on what each role may do. Plan B does not change roles or what a pool account can do.
- **Framing (optional, either plan):** if we want the WebGUI in a frame beside the instructions, UCC adds our address to the allowed list (the existing request). A popup works without it.
- **Concurrency** matters only if several students share an account (for example view-only hunt accounts). With one account per student it does not arise.

## 4. The fallback (plan A)

If plan B is not ready or UCC will not trust CAP's identity provider, CAP **shows each student their account and initial password** on the activity page, so nothing has to be remembered or looked up. Its weakness is that CAP would then hold the preset passwords, which are shared credentials known to UCC. If used: faculty supply the list (they already hold the preset passwords), CAP stores it encrypted in a restricted store (not in the repository, logs, or any AI tool), reveals a password only to the student it is assigned to, logs each reveal, and purges the list at semester end. David reviews this before it is built. Plan A needs nothing from UCC beyond the optional framing entry, and must be ready before the Spring 2027 pilot whatever happens to plan B. Resetting a forgotten password stays with faculty, as today; CAP only displays the account and initial password.

## 5. Why plan B puts weight on launch verification

CAP becomes a system that can create SAP logins. If a forged launch could pass, anyone could obtain a login to the semester's instance. So the issuing endpoint is built only on top of verified launches (A1, including `aud` and `deployment_id`), and A1 is required before any real student.

## 6. Alternatives considered

| Alternative | Why not (for now) |
|---|---|
| **Campus login straight to SAP** | CAP holds no campus ID, and the pool accounts are not tied to students. Someone has to map about 500 students to accounts each semester, which moves the problem to UCC. |
| **Desktop SAP GUI with certificates (SNC or X.509)** | Heavy, and the exercise uses the WebGUI. |
| **An intermediary identity service** between CAP and SAP | A fallback if UCC will not trust a CAP-run identity provider but will trust a standard one. More parts, and probably a cost. Revisit after UCC's answer. |

## 7. Open questions

**For UCC: one question.**

1. **Release support:** does S/4HANA 2023 FPS03 support SAML 2.0 sign-in to the WebGUI as the design assumes? **Answered: yes (UCC, 2026-12-21; §9).**

**Not questions for UCC (Kent, 2026-12-19):**

- **Test instance:** UCC has already said it will provide one. A request already granted, not a question.
- **Security review:** what it needs and how long it takes is up to UCC. We do not prompt them; we answer what they ask.
- **Faculty rights, network reach from home, and the semester reset:** Kent can answer these from his own experience of the instance. Record the answers here when they matter (the reset behaviour decides when CAP purges its account mapping; faculty rights decide whether the random-password step below is possible).

**A request in the proposal, not a question:** that the SAML trust be part of UCC's provisioning template, so it carries into each semester's new instance. If UCC declines, the trust is set up once per semester as a separate step.

## 8. Order of work

1. Send UCC a short proposal (flow, what the assertion carries, key handling, logging, fallback), written for their security review, with the one question in section 7 and the request that the trust be part of provisioning.
2. Choose the custom domain and complete launch verification (A1).
3. With the test instance, build and test the SAML flow against synthetic users.
4. Build the allocation table and plan A in parallel, so the fallback is ready.
5. Pilot in Spring 2027, with plan A ready.

Nothing here connects to the real SAP system. Any contact with a UCC system goes through Kent's formal request to UCC and the data owner, and uses synthetic data only.

## 9. Setup with UCC's test client (2026-12-21)

**UCC's answer (2026-12-21).** SAML 2.0 sign-in is supported. UCC will set up a dedicated test client, configure the SAP side from CAP's identity provider metadata, and add `https://coach.opennote.org` to the allowed framing origins. UCC asked whether the NameID carries the SAP user name. Kent sent the metadata and the answers below the same day.

**What CAP's metadata and assertions say.**

| Setting | Value | Why |
|---|---|---|
| Entity ID | `https://coach.opennote.org/saml/idp` | On our own domain (§3), so it outlives any change of hosting. |
| Sign-in address (`SingleSignOnService`, POST and Redirect) | `https://coach.opennote.org/saml/sso` | Metadata requires one. Used only if SAP starts the sign-in. **Not built.** |
| NameID | The SAP user name exactly as in SAP (for example `LEARN-042`), format `urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified` | Answers UCC's question. SAP maps it straight to the user. The assertion carries nothing else: no name, email, campus ID or Canvas identifier. |
| Who starts the sign-in | **CAP** (identity-provider initiated). The activity page asks CAP for an assertion, using its session token; the page then posts the assertion to SAP's assertion consumer address, with RelayState pointing to the WebGUI. | If SAP started it, the browser would arrive at CAP with no session: CAP's session lives in the page, not in a cookie, because cookies are unreliable inside the Canvas frame. **Asked UCC whether this is acceptable.** |
| Signing key | **Test key:** RSA 3072 with a self-signed certificate ("CAP SAML test IdP", valid 2026-12-21 to 2028-12-20), generated by Kent with OpenSSL. The private key is on Kent's machine only and was never shared. **Production:** a separate key in Secrets Manager, with new metadata sent to UCC. | The test key must never be trusted by a production instance. |
| Metadata | Unsigned XML sent by email; its certificate fingerprint can be confirmed with UCC by phone. Not yet published at an address. | |

**Waiting on UCC:** the test client's service provider metadata (its entity ID and assertion consumer address, which CAP must use as the assertion's audience and destination), the answer on CAP starting the sign-in, and a few `LEARN` test users with the standard exercise data.

**Not built, and needed before a real sign-in test:** launch verification deployed (§5); the issuing endpoint with its audit event, rate limit and off switch (§3); the allocation table (§3); the test private key moved where the function can read it (which secret holds it is still to decide: `cap/lti-dev` is readable by Aliyah, `cap/prod/app` is not); assertion lifetime and one-time use.
