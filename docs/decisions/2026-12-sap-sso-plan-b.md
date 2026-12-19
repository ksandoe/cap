# Decision (proposed): CAP signs students in to SAP with issued SAML assertions for pool accounts (plan B), with issued credentials as the fallback (plan A)

**Date:** 2026-12-19. Written by Claude for Kent. **Status: proposed.** Kent agreed to plan B with plan A as the fallback on 2026-12-19. Not yet reviewed by UCC or David.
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
- Not yet known: whether UCC will trust an identity provider run by CAP, whether a trust setup can survive or be scripted for the semester's new instance, whether the pool accounts can be made SSO-only, and concurrent login limits.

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

**What UCC would need to do** (to confirm with them): configure the instance as a SAML 2.0 service provider that trusts CAP's metadata and signing certificate; map the assertion's name to the SAP user; do this again, or have it carried over, for each semester's new instance; consider disabling password logon for the pool accounts; confirm that several sessions per user, or one per user, are allowed as the exercise needs; and allow framing if we want it (the existing request).

## 4. The fallback (plan A)

If plan B is not ready or UCC will not trust CAP's identity provider, CAP **shows each student their account and initial password** on the activity page, so nothing has to be remembered or looked up. Its weakness is that CAP would then hold the preset passwords, which are shared credentials known to UCC. If used: UCC supplies the list privately, CAP stores it encrypted in a restricted store (not in the repository, logs, or any AI tool), reveals a password only to the student it is assigned to, logs each reveal, and purges the list at semester end. David reviews this before it is built. Plan A needs nothing from UCC and must be ready before the Spring 2027 pilot whatever happens to plan B.

## 5. Why plan B puts weight on launch verification

CAP becomes a system that can create SAP logins. If a forged launch could pass, anyone could obtain a login to the semester's instance. So the issuing endpoint is built only on top of verified launches (A1, including `aud` and `deployment_id`), and A1 is required before any real student.

## 6. Alternatives considered

| Alternative | Why not (for now) |
|---|---|
| **Campus login straight to SAP** | CAP holds no campus ID, and the pool accounts are not tied to students. Someone has to map about 500 students to accounts each semester, which moves the problem to UCC. |
| **Desktop SAP GUI with certificates (SNC or X.509)** | Heavy, and the exercise uses the WebGUI. |
| **An intermediary identity service** between CAP and SAP | A fallback if UCC will not trust a CAP-run identity provider but will trust a standard one. More parts, and probably a cost. Revisit after UCC's answer. |

## 7. Open questions

1. **UCC's trust decision (the gate):** will UCC's security team accept an identity provider run by CAP, or require its own or a standard service? What does their review need, and how long does it take?
2. **Per-semester setup:** can the trust be kept or scripted when the instance is re-provisioned?
3. **SSO-only accounts:** can the pool accounts be set to refuse password logon?
4. **Concurrency:** how many simultaneous sessions per account are allowed?
5. **Test instance:** when, and with which users and data?
6. **Network:** can students reach the WebGUI from home, or only through a campus route? (The framing test in November suggests a browser can reach it.)
7. **Retention and purge:** what does the semester reset do to accounts, so that CAP's mapping can be purged at the same time?

## 8. Order of work

1. Send UCC a short proposal and question list (flow, what the assertion carries, key handling, logging, fallback), written for their security review.
2. Choose the custom domain and complete launch verification (A1).
3. With the test instance, build and test the SAML flow against synthetic users.
4. Build the allocation table and plan A in parallel, so the fallback is ready.
5. Pilot in Spring 2027, with plan A ready.

Nothing here connects to the real SAP system. Any contact with a UCC system goes through Kent's formal request to UCC and the data owner, and uses synthetic data only.
