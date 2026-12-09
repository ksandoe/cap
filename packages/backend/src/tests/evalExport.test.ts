/**
 * The conversation extract (docs/extracting-conversations.md). Each safety property has a
 * test that fails if the property is removed: reading every page of the table, escaping
 * text so a spreadsheet cannot run it, and refusing to write inside a repository.
 */
import { describe, it, expect } from 'vitest';
import fs   from 'fs';
import os   from 'os';
import path from 'path';
import {
  scanAll, normalizeAttempt, csvCell, toCsv, buildExtract, identifierHints, insideGitRepo,
} from '../services/research/evalExport';

// A minimal CSV reader, only for checking that what we write reads back exactly.
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false;
  const body = text.replace(/^﻿/, '');
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r' && body[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += c;
  }
  return rows;
}

const rec = (over: Record<string, any> = {}) => ({
  attemptId: 'a1', moduleId: 'sim-sales-process', recipeVersion: 2, attemptNumber: 1,
  completedAt: '2026-12-01T10:00:00.000Z',
  evaluation: {
    overallScore: 80, badgeAwarded: true,
    dimensionRatings: [{ dimensionName: 'Process', score: 90 }, { dimensionName: 'Reflection', score: 70 }],
  },
  transcript: [
    { role: 'assistant', content: 'What did you notice?' },
    { role: 'user', content: 'The net value was off, so I checked the discount.' },
  ],
  ...over,
});

describe('scanAll', () => {
  it('follows LastEvaluatedKey until the table is exhausted', async () => {
    const pages = [
      { Items: [{ attemptId: 'a' }, { attemptId: 'b' }], LastEvaluatedKey: { attemptId: 'b' } },
      { Items: [{ attemptId: 'c' }],                     LastEvaluatedKey: { attemptId: 'c' } },
      { Items: [{ attemptId: 'd' }] },
    ];
    const startKeys: unknown[] = [];
    let n = 0;
    const items = await scanAll(async cmd => {
      startKeys.push((cmd as any).input.ExclusiveStartKey);
      return pages[n++];
    }, 'cap-evaluations');
    expect(items.map(i => i.attemptId)).toEqual(['a', 'b', 'c', 'd']);
    expect(startKeys).toEqual([undefined, { attemptId: 'b' }, { attemptId: 'c' }]);
  });

  it('copes with a page that has no Items', async () => {
    expect(await scanAll(async () => ({}), 't')).toEqual([]);
  });
});

describe('csvCell', () => {
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
  });

  it('stops a spreadsheet running text as a formula', () => {
    for (const bad of ['=SUM(A1)', '+1+1', '-2+3', '@cmd', '\tx']) {
      expect(csvCell(bad).startsWith("'") || csvCell(bad).startsWith('"\'')).toBe(true);
    }
    expect(csvCell('=1+1')).toBe("'=1+1");
  });

  it('leaves numbers, booleans and ordinary text alone, and null empty', () => {
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(true)).toBe('true');
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell(null)).toBe('');
  });
});

describe('normalizeAttempt', () => {
  it('reads dimension names and scores from any of the three shapes', () => {
    const a = normalizeAttempt(rec({ evaluation: { overallScore: 50, dimensions: [
      { dimension: 'A', score: 1 }, { name: 'B', score: 2 }, { dimensionName: 'C', score: 3 },
    ] } }));
    expect(a.dimensions).toEqual([{ name: 'A', score: 1 }, { name: 'B', score: 2 }, { name: 'C', score: 3 }]);
  });

  it('still gives a row for a record with missing or odd fields', () => {
    const a = normalizeAttempt({ attemptId: 'x', evaluation: 'oops', transcript: 'nope' });
    expect(a).toMatchObject({ attemptId: 'x', moduleId: '', overallScore: null, badgeAwarded: null, turns: [] });
    const b = normalizeAttempt({ attemptId: 'y', transcript: [null, { role: 'user' }, { role: 'user', content: 5 }] });
    expect(b.turns.map(t => t.content)).toEqual(['', '5']);
  });
});

describe('buildExtract', () => {
  const records = [
    rec({ attemptId: 'late',  completedAt: '2026-12-02T00:00:00.000Z' }),
    rec({ attemptId: 'early', completedAt: '2026-12-01T00:00:00.000Z' }),
    rec({ attemptId: 'other', moduleId: 'a-module', completedAt: '2026-12-03T00:00:00.000Z',
          evaluation: { overallScore: 40, dimensionRatings: [{ dimensionName: 'Extra', score: 40 }] },
          transcript: [] }),
  ];
  const x = buildExtract(records);

  it('orders by module, then completion time', () => {
    expect(x.attempts.map(a => a.attemptId)).toEqual(['other', 'early', 'late']);
  });

  it('writes one JSONL line per record, identical to the stored record', () => {
    const lines = x.jsonl.trim().split('\n').map(l => JSON.parse(l));
    expect(lines).toHaveLength(3);
    expect(lines.find(l => l.attemptId === 'early')).toEqual(records[1]);
  });

  it('has one column per dimension across all records, and counts turns and words', () => {
    const rows = parseCsv(x.attemptsCsv);
    const head = rows[0];
    expect(head).toEqual(expect.arrayContaining(['dim: Extra', 'dim: Process', 'dim: Reflection']));
    const early = rows.find(r => r[0] === 'early')!;
    const col = (name: string) => early[head.indexOf(name)];
    expect(col('turns')).toBe('2');
    expect(col('learnerTurns')).toBe('1');
    expect(col('learnerWords')).toBe('10');
    expect(col('dim: Process')).toBe('90');
    expect(col('dim: Extra')).toBe('');        // this attempt has no such dimension
  });

  it('writes turns.csv so that awkward text reads back exactly', () => {
    const tricky = 'He said, "net value", then\nnew line, and =1+1';
    const y = buildExtract([rec({ transcript: [{ role: 'user', content: tricky }] })]);
    const row = parseCsv(y.turnsCsv)[1];
    expect(row[3]).toBe('user');
    expect(row[5]).toBe(tricky);   // "=" is not at the start, so the text is unchanged
    const z = buildExtract([rec({ transcript: [{ role: 'user', content: '=HYPERLINK("x")' }] })]);
    expect(parseCsv(z.turnsCsv)[1][5]).toBe(`'=HYPERLINK("x")`);
  });

  it('summarizes per module', () => {
    const early = x.byModule.find(m => m.moduleId === 'sim-sales-process')!;
    expect(early).toMatchObject({ attempts: 2, meanScore: 80, badgesAwarded: 2, emptyTranscripts: 0, turns: 4 });
    expect(x.byModule.find(m => m.moduleId === 'a-module')!.emptyTranscripts).toBe(1);
  });
});

describe('identifierHints', () => {
  it('counts what looks like an identifier in the learner\'s words only', () => {
    const a = normalizeAttempt(rec({ transcript: [
      { role: 'assistant', content: 'Write to help@example.edu or call 530-555-0100' },
      { role: 'user', content: 'I am jo@example.edu, phone (530) 555-0123, id 123456789.' },
    ] }));
    const h = identifierHints([a, normalizeAttempt(rec({ attemptId: 'b' }))]);
    expect(h).toEqual({ emails: 1, phones: 1, longNumbers: 1, attemptsAffected: 1 });
  });
});

describe('insideGitRepo', () => {
  it('is true inside this repository and false in a fresh temp folder', () => {
    expect(insideGitRepo(__dirname)).toBe(true);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-extract-'));
    try { expect(insideGitRepo(tmp)).toBe(false); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});

describe('toCsv', () => {
  it('starts with a byte-order mark and ends each line with CRLF', () => {
    const out = toCsv(['a', 'b'], [[1, 'x']]);
    expect(out.startsWith('﻿')).toBe(true);
    expect(out.endsWith('\r\n')).toBe(true);
  });
});
