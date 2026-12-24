/**
 * evalExport.ts — Turn the de-identified evaluation records (cap-evaluations) into a flat
 * extract for analysis. Pure functions, no AWS calls except through the `send` the caller
 * passes in; the command-line wrapper is scripts/export-evaluations.ts.
 *
 * What is in the table: one item per COMPLETED real attempt (attemptId, moduleId,
 * recipeVersion, attemptNumber, evaluation, transcript, completedAt). Abandoned
 * conversations, check-in answers, simulator events and timing are not in it. See
 * docs/extracting-conversations.md.
 *
 * Records are read defensively: a record with a missing or odd field still produces a row
 * (empty cells) rather than stopping the extract.
 */
import fs   from 'fs';
import path from 'path';
import { ScanCommand } from '@aws-sdk/lib-dynamodb';

/**
 * True when `dir` is inside a git repository (a `.git` folder, or a `.git` file in a
 * worktree, somewhere above it). The export refuses such a folder by default so that an
 * extract is never committed by accident.
 */
export function insideGitRepo(dir: string): boolean {
  let d = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(d, '.git'))) return true;
    const parent = path.dirname(d);
    if (parent === d) return false;
    d = parent;
  }
}

type ScanPage = { Items?: Record<string, any>[]; LastEvaluatedKey?: Record<string, any> };
export type SendScan = (command: ScanCommand) => Promise<ScanPage>;

/**
 * Read EVERY item in a table. A DynamoDB scan returns at most about 1 MB a page and says
 * where to continue; reading one page silently drops the rest, which for a table of
 * transcripts happens after a few dozen attempts.
 */
export async function scanAll(send: SendScan, tableName: string): Promise<Record<string, any>[]> {
  const items: Record<string, any>[] = [];
  let startKey: Record<string, any> | undefined;
  do {
    const page = await send(new ScanCommand({ TableName: tableName, ExclusiveStartKey: startKey }));
    items.push(...(page.Items ?? []));
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return items;
}

export interface Turn { index: number; role: string; content: string; words: number }
export interface Attempt {
  attemptId:     string;
  /** The activity (WP8 part B). Several activities can use one module; see recipeModuleId. */
  moduleId:      string;
  /** The authored module the activity used. Records made before WP8 part B have none: their
   *  module is their activity ID. */
  recipeModuleId: string;
  recipeVersion: number | null;
  attemptNumber: number | null;
  completedAt:   string;
  overallScore:  number | null;
  badgeAwarded:  boolean | null;
  dimensions:    { name: string; score: number | null }[];
  turns:         Turn[];
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

const countWords = (s: string): number => (s.trim() ? s.trim().split(/\s+/).length : 0);

export function normalizeAttempt(rec: Record<string, any>): Attempt {
  const ev      = rec.evaluation && typeof rec.evaluation === 'object' ? rec.evaluation as Record<string, any> : {};
  const ratings = Array.isArray(ev.dimensionRatings) ? ev.dimensionRatings
                : Array.isArray(ev.dimensions)       ? ev.dimensions : [];
  const rawTurns = Array.isArray(rec.transcript) ? rec.transcript : [];
  return {
    attemptId:     String(rec.attemptId ?? ''),
    moduleId:      String(rec.moduleId ?? ''),
    recipeModuleId: String(rec.recipeModuleId ?? rec.moduleId ?? ''),
    recipeVersion: num(rec.recipeVersion),
    attemptNumber: num(rec.attemptNumber),
    completedAt:   typeof rec.completedAt === 'string' ? rec.completedAt : '',
    overallScore:  num(ev.overallScore),
    badgeAwarded:  typeof ev.badgeAwarded === 'boolean' ? ev.badgeAwarded : null,
    dimensions:    ratings.filter((d: any) => d && typeof d === 'object').map((d: any) => ({
      name:  String(d.dimensionName ?? d.dimension ?? d.name ?? '?'),
      score: num(d.score),
    })),
    turns: rawTurns
      .filter((t: any) => t && typeof t === 'object')
      .map((t: any, i: number): Turn => {
        const content = typeof t.content === 'string' ? t.content : String(t.content ?? '');
        return { index: i + 1, role: String(t.role ?? ''), content, words: countWords(content) };
      }),
  };
}

type Cell = string | number | boolean | null;

/**
 * One CSV cell. Quotes and line breaks are escaped per RFC 4180. A text cell that starts
 * with = + - @ (or a tab or carriage return) gets a leading apostrophe, because Excel and
 * Sheets would otherwise run it as a formula, and transcripts are free text typed by a
 * person. The JSONL file is the faithful copy; the CSV is for opening in a spreadsheet.
 */
export function csvCell(v: Cell): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const guarded = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

/** A CSV with a leading byte-order mark so Excel reads the UTF-8 (curly quotes, accents). */
export function toCsv(columns: string[], rows: Cell[][]): string {
  return '﻿' + [columns, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const isLearner = (role: string) => role === 'user';

export interface IdentifierHints {
  emails: number; phones: number; longNumbers: number; attemptsAffected: number;
}

/** Counts of things in the learner's own words that look like identifiers. Counts only. */
export function identifierHints(attempts: Attempt[]): IdentifierHints {
  const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const phoneRe = /(?<!\d)(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/g;
  const longRe  = /(?<!\d)\d{8,}(?!\d)/g;
  const out = { emails: 0, phones: 0, longNumbers: 0, attemptsAffected: 0 };
  for (const a of attempts) {
    const text = a.turns.filter(t => isLearner(t.role)).map(t => t.content).join('\n');
    const e = (text.match(emailRe) ?? []).length;
    const p = (text.match(phoneRe) ?? []).length;
    const l = (text.match(longRe) ?? []).length;
    out.emails += e; out.phones += p; out.longNumbers += l;
    if (e + p + l > 0) out.attemptsAffected++;
  }
  return out;
}

export interface ModuleSummary {
  moduleId: string; attempts: number; first: string; last: string;
  meanScore: number | null; badgesAwarded: number; emptyTranscripts: number; turns: number;
}

export interface Extract {
  attempts:     Attempt[];
  jsonl:        string;
  attemptsCsv:  string;
  turnsCsv:     string;
  dimensionNames: string[];
  byModule:     ModuleSummary[];
  hints:        IdentifierHints;
}

/** Build every output from the raw table items. Order: module, then completion time. */
export function buildExtract(rawItems: Record<string, any>[]): Extract {
  const sorted = [...rawItems].sort((a, b) =>
    String(a.moduleId ?? '').localeCompare(String(b.moduleId ?? '')) ||
    String(a.completedAt ?? '').localeCompare(String(b.completedAt ?? '')));
  const attempts = sorted.map(normalizeAttempt);

  const dimensionNames = [...new Set(attempts.flatMap(a => a.dimensions.map(d => d.name)))].sort();
  const attemptColumns = [
    'attemptId', 'moduleId', 'recipeModuleId', 'recipeVersion', 'attemptNumber', 'completedAt',
    'overallScore', 'badgeAwarded', 'turns', 'learnerTurns', 'assistantTurns',
    'learnerWords', 'assistantWords', ...dimensionNames.map(n => `dim: ${n}`),
  ];
  const attemptRows = attempts.map(a => {
    const learner   = a.turns.filter(t => isLearner(t.role));
    const assistant = a.turns.filter(t => t.role === 'assistant');
    const score = (name: string) => a.dimensions.find(d => d.name === name)?.score ?? null;
    return [
      a.attemptId, a.moduleId, a.recipeModuleId, a.recipeVersion, a.attemptNumber, a.completedAt,
      a.overallScore, a.badgeAwarded, a.turns.length, learner.length, assistant.length,
      learner.reduce((s, t) => s + t.words, 0), assistant.reduce((s, t) => s + t.words, 0),
      ...dimensionNames.map(score),
    ] as Cell[];
  });
  const turnRows = attempts.flatMap(a =>
    a.turns.map(t => [a.attemptId, a.moduleId, t.index, t.role, t.words, t.content] as Cell[]));

  const moduleIds = [...new Set(attempts.map(a => a.moduleId))];
  const byModule = moduleIds.map((moduleId): ModuleSummary => {
    const mine   = attempts.filter(a => a.moduleId === moduleId);
    const scores = mine.map(a => a.overallScore).filter((s): s is number => s !== null);
    const times  = mine.map(a => a.completedAt).filter(Boolean).sort();
    return {
      moduleId, attempts: mine.length,
      first: times[0] ?? '', last: times[times.length - 1] ?? '',
      meanScore: scores.length ? Math.round((scores.reduce((s, n) => s + n, 0) / scores.length) * 10) / 10 : null,
      badgesAwarded: mine.filter(a => a.badgeAwarded === true).length,
      emptyTranscripts: mine.filter(a => a.turns.length === 0).length,
      turns: mine.reduce((s, a) => s + a.turns.length, 0),
    };
  });

  return {
    attempts,
    jsonl:       sorted.map(r => JSON.stringify(r)).join('\n') + (sorted.length ? '\n' : ''),
    attemptsCsv: toCsv(attemptColumns, attemptRows),
    turnsCsv:    toCsv(['attemptId', 'moduleId', 'turn', 'role', 'words', 'content'], turnRows),
    dimensionNames, byModule, hints: identifierHints(attempts),
  };
}
