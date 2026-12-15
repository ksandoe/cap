/**
 * completionDb on DynamoDB: listNeedingGrade must read every page of the scan, and delete
 * must address one record by its full key.
 *
 * A scan returns at most about 1 MB and then applies the filter, so reading one page would
 * silently drop the owed grades beyond the first thousand or so records. The local JSON store
 * has no pages, so only a test that fakes the DynamoDB client can catch this.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

const sent: any[] = [];
const pages = [
  { Items: [{ learnerKey: 'a', activityId: 'm', gradeState: 'failed' }], LastEvaluatedKey: { learnerKey: 'a', activityId: 'm' } },
  { Items: [],                                                            LastEvaluatedKey: { learnerKey: 'b', activityId: 'm' } },
  { Items: [{ learnerKey: 'c', activityId: 'm', gradeState: 'pending' }] },
];

vi.mock('../db/ddbClient', () => ({
  makeDocClient: () => ({
    send: async (cmd: any) => { sent.push({ name: cmd.constructor.name, input: cmd.input }); return pages[sent.length - 1] ?? {}; },
  }),
}));

let completionDb: typeof import('../db/completionDb')['completionDb'];
const saved = { local: process.env.USE_LOCAL_DB, table: process.env.DYNAMODB_TABLE_COMPLETIONS };

beforeAll(async () => {
  process.env.USE_LOCAL_DB = 'false';
  process.env.DYNAMODB_TABLE_COMPLETIONS = 'cap-completions';
  vi.resetModules();
  ({ completionDb } = await import('../db/completionDb'));
});

afterAll(() => {
  if (saved.local === undefined) delete process.env.USE_LOCAL_DB; else process.env.USE_LOCAL_DB = saved.local;
  if (saved.table === undefined) delete process.env.DYNAMODB_TABLE_COMPLETIONS; else process.env.DYNAMODB_TABLE_COMPLETIONS = saved.table;
});

describe('completionDb.listNeedingGrade on DynamoDB', () => {
  it('follows LastEvaluatedKey through every page, including an empty one', async () => {
    const records = await completionDb.listNeedingGrade();
    expect(records.map((r: any) => r.learnerKey)).toEqual(['a', 'c']);
    expect(sent).toHaveLength(3);
    expect(sent.map(s => s.input.ExclusiveStartKey)).toEqual([
      undefined, { learnerKey: 'a', activityId: 'm' }, { learnerKey: 'b', activityId: 'm' },
    ]);
    for (const s of sent) expect(s.input.FilterExpression).toBe('gradeState = :pending OR gradeState = :failed');
  });
});

describe('completionDb.delete on DynamoDB', () => {
  it('deletes exactly one record by its full key', async () => {
    sent.length = 0;
    await completionDb.delete('learner-1', 'lifecycle-test');
    expect(sent).toHaveLength(1);
    expect(sent[0].name).toBe('DeleteCommand');
    expect(sent[0].input).toEqual({ TableName: 'cap-completions', Key: { learnerKey: 'learner-1', activityId: 'lifecycle-test' } });
  });
});
