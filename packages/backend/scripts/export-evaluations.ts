/**
 * export-evaluations.ts — Read-only extract of the completed conversations in the
 * cap-evaluations table, for planning an analysis.
 *
 *   cd packages/backend
 *   AWS_PROFILE=<a profile that can read cap-evaluations> \
 *     npx tsx scripts/export-evaluations.ts --out C:/Users/<you>/cap-extracts
 *
 * Options:
 *   --out <dir>        Required. A new folder evaluations-<timestamp> is made inside it.
 *   --module <id>      Only this module's attempts.
 *   --table <name>     Table name (default: DYNAMODB_TABLE_EVALUATIONS, else cap-evaluations).
 *   --allow-in-repo    Allow an output folder inside a git repository (refused by default,
 *                      so that an extract is never committed by accident).
 *
 * It only reads (Scan). It writes three files and a README into the new folder:
 * attempts.jsonl (the full records), attempts.csv (one row per attempt), turns.csv (one row
 * per conversation turn). It prints counts, never transcript text. See
 * docs/extracting-conversations.md for what the table does and does not contain.
 */
import fs   from 'fs';
import path from 'path';
import { makeDocClient } from '../src/db/ddbClient';
import { scanAll, buildExtract, insideGitRepo } from '../src/services/research/evalExport';

function usage(message?: string): never {
  if (message) console.error(`${message}\n`);
  console.error('Usage: npx tsx scripts/export-evaluations.ts --out <dir> [--module <id>] [--table <name>] [--allow-in-repo]');
  process.exit(message ? 1 : 0);
}

const argv = process.argv.slice(2);
const opts = { out: '', module: '', table: '', allowInRepo: false };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--help' || a === '-h') usage();
  else if (a === '--allow-in-repo') opts.allowInRepo = true;
  else if (a === '--out' || a === '--module' || a === '--table') {
    const v = argv[++i];
    if (!v || v.startsWith('--')) usage(`${a} needs a value`);
    if (a === '--out') opts.out = v; else if (a === '--module') opts.module = v; else opts.table = v;
  } else usage(`Unknown option: ${a}`);
}
if (!opts.out) usage('--out is required');

async function main(): Promise<void> {
  const outRoot = path.resolve(opts.out);
  if (insideGitRepo(outRoot) && !opts.allowInRepo) {
    console.error(`Refusing to write inside a git repository: ${outRoot}\n` +
      'Choose a folder outside the repo (an extract must never be committed), or pass --allow-in-repo.');
    process.exit(1);
  }

  process.env.AWS_REGION = process.env.AWS_REGION ?? 'us-east-1';
  const table = opts.table || process.env.DYNAMODB_TABLE_EVALUATIONS || 'cap-evaluations';
  const ddb   = makeDocClient();

  let items: Record<string, any>[];
  try {
    items = await scanAll(cmd => ddb.send(cmd) as any, table);
  } catch (err: any) {
    // The error NAME only (for example AccessDeniedException), never its text.
    console.error(`Could not read table "${table}": ${err?.name ?? 'unknown error'}.`);
    console.error('Check the AWS profile can read it (aws dynamodb describe-table --table-name ' + table + ').');
    process.exit(1);
  }
  if (opts.module) items = items.filter(r => r.moduleId === opts.module);

  const x = buildExtract(items);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  const dir = path.join(outRoot, `evaluations-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });

  fs.writeFileSync(path.join(dir, 'attempts.jsonl'), x.jsonl);
  fs.writeFileSync(path.join(dir, 'attempts.csv'), x.attemptsCsv);
  fs.writeFileSync(path.join(dir, 'turns.csv'), x.turnsCsv);
  fs.writeFileSync(path.join(dir, 'README.txt'), [
    `Extract of ${table}, ${new Date().toISOString()}`,
    opts.module ? `Module filter: ${opts.module}` : 'All modules',
    `Attempts: ${x.attempts.length}`,
    '',
    'attempts.jsonl  One completed attempt per line: the stored record as is (attemptId, moduleId,',
    '                recipeVersion, attemptNumber, evaluation, transcript, completedAt).',
    'attempts.csv    One row per attempt: scores, turn and word counts, one column per rating dimension.',
    'turns.csv       One row per conversation turn (role: user = the learner, assistant = the AI).',
    '',
    'The CSV files put an apostrophe before any text that starts with = + - or @, so a spreadsheet',
    'does not run it as a formula. Use attempts.jsonl when the exact text matters.',
    'Only completed real attempts are in the table: no abandoned conversations, check-in answers,',
    'simulator events or timing. Transcripts are free text: treat this folder as research data.',
    '',
  ].join('\n'));

  console.log(`Read ${items.length} item(s) from ${table}${opts.module ? ` (module ${opts.module})` : ''}.`);
  for (const m of x.byModule) {
    console.log(`  ${m.moduleId}: ${m.attempts} attempt(s), ${m.turns} turn(s), mean score ${m.meanScore ?? 'n/a'}, ` +
      `${m.badgesAwarded} badge(s), ${m.emptyTranscripts} empty transcript(s), ${m.first || '?'} to ${m.last || '?'}`);
  }
  console.log(`Rating dimensions: ${x.dimensionNames.length ? x.dimensionNames.join(', ') : '(none)'}`);
  const h = x.hints;
  console.log(`Possible identifiers in learner text (counts only): ${h.emails} email(s), ${h.phones} phone number(s), ` +
    `${h.longNumbers} number(s) of 8+ digits, in ${h.attemptsAffected} attempt(s).`);
  console.log(`Wrote: ${dir}`);
}

main().catch(err => { console.error(`Export failed: ${err?.name ?? 'error'}`); process.exit(1); });
