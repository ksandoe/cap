# Setting up the consent survey in Qualtrics

**For:** whoever builds the survey in Qualtrics (Kent or Arash). Written by Claude, 2026-12-22.
**Design:** `docs/decisions/2026-12-survey-launch.md` (why it works this way; §10 is what was built). **Tasks:** `docs/work-packages/wp7-survey-launch.md` S7.

CAP opens the survey with a one-time ticket in the address (`?ct=…`). The survey hands the ticket back to CAP twice, server to server: once at the start to learn the student's learner key, once at the end to report that the survey was completed. CAP never sees the answers.

Qualtrics' menus move around; the element names below are what to look for, not exact labels.

## Before you start

1. **CAP is deployed with the survey launch**, and `SURVEY_HOST_ALLOWLIST` on both functions holds the host of the survey's address (the part between `https://` and the next `/` in its anonymous link).
2. **The shared secret exists.** Generate it in your own PowerShell window, never in a chat:

   ```powershell
   $b = New-Object byte[] 48; [Security.Cryptography.RNGCryptoServiceProvider]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString('x2') }) -join ''
   ```

   Put the result in the AWS secret `cap/prod/app` as `SURVEY_SERVICE_SECRET`, and in the two Web Service elements below. Nowhere else: not in the repository, a ticket, an email or a chat. Anyone who can edit the survey can read it, so keep edit rights to the research team.
3. **The survey exists in CAP:** admin app, Instructor → Activities → Add activity → Qualtrics survey, with the survey's anonymous link as its address (an existing survey made on the old Authoring → Surveys page: Make it an activity). The survey assignment in Canvas has been launched once and the survey chosen on the setup page.

## The survey flow

In Survey flow, from the top:

1. **Embedded Data** (first element). Fields: `ct`, `learnerKey`, `resolveStatus`, `capStatus`. Leave every value empty: `ct` then fills itself from the address.
2. **Web Service: resolve.**
   - URL: `https://coach.opennote.org/survey/resolve`, method **POST**.
   - Body, sent as JSON: `ct` = `${e://Field/ct}`.
   - Custom header: `X-CAP-Survey-Secret` = the secret.
   - Set embedded data from the response: `resolveStatus` ← `status`, `learnerKey` ← `learnerKey`.
3. **Branch:** if `resolveStatus` is equal to `already_completed` → **End of Survey** with a custom message: "You have already completed this survey. You can close this tab."
4. **Branch:** if `learnerKey` is empty → **End of Survey** with a custom message: "We couldn't connect this survey to CAP. Please close this tab and start the survey again from Canvas." (Any other failure lands here: an expired or reused-elsewhere ticket, a wrong secret, CAP unreachable.)
5. **The consent form and the survey blocks.** Both consent branches must rejoin before step 6. The **last block** is the "I finished" page (below).
6. **Web Service: complete.**
   - URL: `https://coach.opennote.org/survey/complete`, method **POST**, the same body and header as step 2.
   - Set embedded data from the response: `capStatus` ← `status`.
   - Do **not** tick "fire and forget": the answer must be saved.
7. **End of Survey:** redirect to `https://coach.opennote.org/survey/done`. That page says "You're done" and tries to close the tab.

**Survey options:** turn on **Anonymize responses**, so Qualtrics records no IP address or location.

## The "I finished" page (Kent, 2026-12-24)

Qualtrics runs step 6, and so tells CAP the survey is done, only when the student presses the button on the **last page**. A student who answers everything and closes the tab has not submitted: no completion, no grade, and the Canvas page stays at "Not started". So the last page exists only to hold one large button, **I finished**, and students are told from the start that they are not done until they press it. CAP's landing page in Canvas says the same.

1. **Add a block** after the last survey block, for example "Finish". It must be the last block both consent branches reach before step 6.
2. In it, one **Text / Graphic** item: "**You're not done yet.** Press **I finished** below to submit your survey. Until you press it, your answers are not submitted and the assignment is not complete."
3. **Block options → Next/previous button text** (the menu on the block): set Next to `I finished`. Turn the back button off for this block if the survey shows one, so the last thing on screen is the one button.
4. **Make the button large (optional).** On the text item, add JavaScript:

   ```javascript
   Qualtrics.SurveyEngine.addOnReady(function () {
     var b = document.getElementById('NextButton') || document.getElementById('next-button');
     if (b) { b.style.fontSize = '1.5em'; b.style.padding = '16px 40px'; }
   });
   ```

   The button's ID depends on the survey's layout; this covers the two common ones. The block-option text and this snippet come from Qualtrics community posts, not official documentation, so check both in Preview: the last page shows a large **I finished**, and no other page's button changed.
5. **On the first page**, say it once too, for example: "When you reach the end, press **I finished**. You are not done until you do."

## What the answers mean

| Call | Answer | Meaning |
|---|---|---|
| resolve | `ok` with `learnerKey` | The ticket is live. The key is stored on the response. |
| resolve | `already_completed` | This student has a counted response already. End before the consent question. |
| resolve | 404, 401, 429 or 503 | Ticket unknown or expired, wrong secret, too many wrong secrets, or the secret is not set in CAP. `learnerKey` stays empty. |
| complete | `recorded` | **This is the counted response.** CAP has marked the assignment complete and sent 1.0 to Canvas. |
| complete | `duplicate` | The student already had a counted response. Exclude this one. |
| complete | empty | The call failed. The response still counts if CAP later marks it complete (S6); until then the landing page does not say Completed. |

**For the analysis:** the counted response for each learner key is the one with `capStatus = recorded`. Exclude `duplicate` and empty, unless S6 recovery has marked an empty one complete.

## Testing it (S7)

On the dev Canvas, with a test student and synthetic answers only:

1. Launch the survey assignment: the frame says "Not started" and "Start the survey".
2. Start: a new tab opens on the survey. Consent and answer, but **close the tab on the "I finished" page without pressing it**. The frame still says the survey is open, with the "not done until you press I finished" box; no grade. Open the assignment again from Canvas and finish, this time pressing **I finished**. The tab ends on "You're done".
3. The frame says "Completed", and the dev gradebook shows 1.0.
4. The response in Qualtrics has `capStatus = recorded` and a `learnerKey`. Check that it is the test student's by comparing only the first few characters with CAP's, never by pasting keys into chat or a file.
5. Try again three ways: relaunch from Canvas (no button), reuse an old open survey tab (ends at "already completed"), and two tabs started before finishing either (one `recorded`, one `duplicate`).
