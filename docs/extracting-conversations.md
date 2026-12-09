# Extracting the conversations

A read-only command that copies the completed conversations out of the `cap-evaluations` table into files on your own machine, so an analysis can be planned on real shapes of data. Written 2026-12. The data in the table so far is synthetic test data; the same command is what a researcher would use later, under the IRB and the rules below.

## Run it
From `packages/backend`, with an AWS profile that can **read** the `cap-evaluations` table:

```bash
AWS_PROFILE=<profile> npx tsx scripts/export-evaluations.ts --out C:/Users/<you>/cap-extracts
```

- `--out` is required. A new folder `evaluations-<date>T<time>` is made inside it, so nothing is overwritten.
- The command **refuses a folder inside a git repository**, so an extract is not committed by accident. (`--allow-in-repo` overrides this; don't.)
- `--module <id>` limits it to one module. `--table <name>` overrides the table name.
- Check the profile first: `aws dynamodb describe-table --table-name cap-evaluations --query Table.ItemCount`. If that is denied, ask for a **read-only** policy (`dynamodb:Scan` and `dynamodb:GetItem` on that table). Do not use a deploy profile for this.
- It prints counts only, never transcript text, and a count of things in the learner's words that look like identifiers (emails, phone numbers, numbers of 8 or more digits). That count is a heads-up, not a redaction.

## What you get
| File | Contents |
|---|---|
| `attempts.jsonl` | One completed attempt per line, exactly as stored: `attemptId`, `moduleId`, `recipeVersion`, `attemptNumber`, `evaluation`, `transcript`, `completedAt`. Use this when exact text matters. |
| `attempts.csv` | One row per attempt: module, version, attempt number, completion time, overall score, badge, turn and word counts for the learner and the AI, and one column per rating dimension (`dim: <name>`). |
| `turns.csv` | One row per conversation turn: attempt, turn number, role (`user` is the learner, `assistant` is the AI), word count, text. For reading and coding conversations. |
| `README.txt` | When and from where it was made. |

The CSV files put an apostrophe before any text that starts with `=`, `+`, `-` or `@`, so a spreadsheet does not run learner text as a formula, and start with a byte-order mark so Excel reads the characters correctly. They read back exactly in any other CSV reader except for that apostrophe.

## What is not in it
The table holds one item per **completed real attempt** and nothing else. So an analysis plan cannot rely on:
- **Abandoned or unfinished conversations.** They live in the session record, which is deleted on completion or when it expires.
- **Check-in answers**, which are kept only on the session.
- **Simulator events and the net value**, which are in `cap-sim-state` and are not linked to an attempt.
- **Timing within a conversation.** Only the completion time is stored. Relative timestamps are planned, not built.
- **The lifecycle test activity**, which writes no research record by design.

If the analysis needs any of these, decide that before the pilot. The completion record in work package 6 (B3) is the natural place to add them.

## Handling
- The records carry no student identifiers by construction, but transcripts are **free text typed by a person** and can contain names, emails or stories. Treat an extract as research data: the IRB protocol governs real data, and David should agree where it is stored.
- **Real student conversations must not be pasted or uploaded into Claude or any other AI tool**, under the pilot license terms. Plan the analysis on synthetic data; run the real analysis locally. A codebook and method written now carry over.
- Keep extracts out of the repository and, for real data, out of a synced personal folder such as OneDrive.
- The admin Evaluations page (`/admin/evaluations`) reads the same table one attempt at a time and has no download.

## Known limit elsewhere (fixed in PR 91)
`evalDb.listForModule` (used by the admin Evaluations page) read a single page of the table. A DynamoDB scan returns about 1 MB at a time, so once the table was larger than that, records beyond the first page were silently missing from the page. PR 91 fixes it; until that is deployed, the deployed page can miss records. This extract command reads every page and is not affected.
