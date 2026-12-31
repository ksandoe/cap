# Production readiness package

**Purpose.** Give Mir and his team the evidence they need to approve CAP for the production Canvas instance, for the MINS 301 pilot that starts on 2027-01-25. The case rests on evidence: a written test protocol run step by step against one fixed version, with every result recorded; a security and privacy review by someone other than the builders; and an honest list of what is still open.

**Started:** 2026-12-28 (Claude, for Kent). **Target for the package to reach Mir:** 2027-01-06.

## What this package covers

**Mir's review only.** Mir's team decides whether CAP may have a production LTI developer key, which placements and scopes it gets, and how it is deployed. Their concern is what students (and instructors, inside Canvas) interact with: the student app and its Canvas integration. This package covers that and nothing else.

**The campus ITPR is a separate process.** It runs in parallel with Mir's review, but it is distinct: it gets its own documents, and nothing here is written for it.

**Not in this package** (Kent, 2026-12-30):

| Left out | Why |
|---|---|
| The staff app (authoring, instructor and admin pages) | Students don't use it. Mir's team is concerned only with what students interact with. |
| The consent survey | A matter between the IRB and the CAP team |
| The AI model behind the conversation | Not yet final; chosen after testing. It may come up in ITPR later. |
| Accessibility testing | Postponed |

## What is in the package

| Document | For | Written by | Run or completed by |
|---|---|---|---|
| [`readiness-summary.md`](readiness-summary.md) | Mir's team | Claude for Kent | Kent supplied the facts; the results come from the two documents below |
| [`test-protocol.md`](test-protocol.md) | Evidence that CAP works in Canvas as a student and an instructor would use it | Claude for Kent | **Aliyah** (student developer) runs all of it in test mode, including the setup steps; Kent only creates the empty assignments and does one Test Student check. Production rules are tested in §7 |
| [`security-review.md`](security-review.md) | Evidence that the student app's security and privacy decisions are sound and built as described | Claude for Kent | **David** reviews and signs off; Kent and Devin supply configuration evidence |

The detailed records stay where they are: `docs/pre-launch-review-list.md` (every security and privacy decision), `docs/decisions/` and `infra/`. The package points to them and does not copy them.

When the results are in, the summary becomes a short Word or PDF document for Mir. The repository copy stays the source.

## Gates before the package goes to Mir

These must be true, or be stated in the summary as open with a reason Mir can accept.

1. **The open security gaps are closed or explicitly accepted.** From the pre-launch list: the session token in the address (row 3), any site can frame the app (row 6), `/session/:id` ownership check (row 5), and the untriaged dependency alerts (row 31). See `security-review.md` §3. *Built and deployed to dev 2026-12-29: rows 3, 5, 6 in ksandoe/cap#124, row 31 in ksandoe/cap#125 (everything fixed except `quill`, which is accepted); student function v22, with `cap-launch-codes` created and `FRAME_ANCESTORS` set. Still to do: David's review. Also deployed since the package was started: a grade Canvas refuses for good (422) is no longer retried (pre-launch row 50, v23).*
2. **Aliyah's protocol has been run** on the dev Canvas, with every gating test passed or explained.
3. **David has signed off** `security-review.md`, or listed what they will not sign off and why.
4. **The summary's (Kent) facts are filled in.** *Done 2026-12-30, except the test and review results.*
5. **Retention is enforced as the summary says.** Student records expire on 2027-12-31 (`RECORD_EXPIRES_ON`). *Done on dev 2026-12-30: ksandoe/cap#128 deployed (student v24, admin v7), date and time to live set, logs kept 180 days. Production repeats the console steps (security review 5.9).*

## Timeline

| When | What | Who |
|---|---|---|
| 2026-12-28 to 12-31 | Close or accept the gaps in gate 1 (built and deployed 12-29) | Claude builds, David reviews, Devin deploys, Kent configures |
| 2027-01-02 to 01-05 | Aliyah runs the protocol; David runs the review. The two are independent: neither waits on the other, and each works only with Kent | Aliyah, David |
| 2027-01-05 | Fix or explain failures; fill in the summary | Kent, Claude |
| **2027-01-06** | **Package to Mir** | Kent |
| After Mir approves | Production developer key, production function and secrets, the production checklist, then a smoke test in a sandbox course on production Canvas (`test-protocol.md` §7) | Mir, Kent, Devin, Aliyah |
| By 2027-01-22 | Production smoke test passed; assignments mapped in the real course | Kent, Aliyah |
| 2027-01-25 | First day of classes | |

The window between 01-06 and 01-22 is short. If Aliyah or David are away over the break, tell Mir the date the evidence will arrive, rather than sending a partial package.

## Rules for everyone working on this package

- **Synthetic data only.** Tests use the dev Canvas course, where only Aliyah, David and Kent are enrolled, plus Canvas's Test Student. No real student data, at any point.
- **No identifiers in evidence.** Screenshots and notes show no Canvas addresses, client or deployment IDs, keys, learner keys, session tokens or secrets. Crop or blur before saving. If one slips into a file, tell Kent; don't just delete it.
- **Results and findings go to Kent, never into the repository.** The repository is public: test results, screenshots and review findings (especially anything not yet fixed) stay in the testers' own copies and are sent to Kent directly. A summary goes into this package once findings are fixed or accepted.
- **Results reach Claude through Kent.** Aliyah and David can't use the Claude license.
- **Nothing is tested against the production Canvas** until Mir has created the production key and asked for the smoke test.
