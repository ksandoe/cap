/**
 * evalDb.listForModule must read every page of the table.
 *
 * A DynamoDB scan returns at most about 1 MB and says where to continue; transcripts are
 * large, so a page holds only a few dozen attempts. Reading one page would silently drop the
 * rest from the admin Evaluations page. The local JSON store used in development and tests
 * has no pages, so nothing else here would catch it.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

const sent: any[] = [];
const pages = [
  { Items: [{ attemptId: 'a', moduleId: 'm' }, { attemptId: 'b', moduleId: 'm' }], LastEvaluatedKey: { attemptId: 'b' } },
  { Items: [],                                                                       LastEvaluatedKey: { attemptId: 'b2' } },
  { Items: [{ attemptId: 'c', moduleId: 'm' }] },
];

vi.mock('../db/ddbClient', () => ({
  makeDocClient: () => ({
    send: async (cmd: any) => { sent.push(cmd.input); return pages[sent.length - 1]; },
  }),
}));

let evalDb: typeof import('../db/evalDb')['evalDb'];
const saved = { local: process.env.USE_LOCAL_DB, table: process.env.DYNAMODB_TABLE_EVALUATIONS };

beforeAll(async () => {
  process.env.USE_LOCAL_DB = 'false';
  process.env.DYNAMODB_TABLE_EVALUATIONS = 'cap-evaluations';
  vi.resetModules();
  ({ evalDb } = await import('../db/evalDb'));
});

afterAll(() => {
  if (saved.local === undefined) delete process.env.USE_LOCAL_DB; else process.env.USE_LOCAL_DB = saved.local;
  if (saved.table === undefined) delete process.env.DYNAMODB_TABLE_EVALUATIONS; else process.env.DYNAMODB_TABLE_EVALUATIONS = saved.table;
});

describe('evalDb.listForModule on DynamoDB', () => {
  it('follows LastEvaluatedKey through every page, including an empty one', async () => {
    const records = await evalDb.listForModule('m');
    expect(records.map(r => r.attemptId)).toEqual(['a', 'b', 'c']);
    expect(sent).toHaveLength(3);
    expect(sent.map(i => i.ExclusiveStartKey)).toEqual([undefined, { attemptId: 'b' }, { attemptId: 'b2' }]);
  });

  it('filters by module on every page', () => {
    for (const input of sent) {
      expect(input.TableName).toBe('cap-evaluations');
      expect(input.FilterExpression).toBe('moduleId = :mid');
      expect(input.ExpressionAttributeValues).toEqual({ ':mid': 'm' });
    }
  });
});
