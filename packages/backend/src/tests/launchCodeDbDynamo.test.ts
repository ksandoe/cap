/**
 * The one-time launch code's DynamoDB calls (A3, launchCodeDb.ts): a code is written only if new,
 * and taken by one conditional delete that returns what it held, so it works once even when two
 * requests race. Only a fake DynamoDB client shows what DynamoDB is sent.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

const sent: { name: string; input: any }[] = [];
let replies: ((cmd: any) => any)[] = [];

vi.mock('../db/ddbClient', () => ({
  makeDocClient: () => ({
    send: async (cmd: any) => {
      sent.push({ name: cmd.constructor.name, input: cmd.input });
      const reply = replies.shift();
      return reply ? reply(cmd) : {};
    },
  }),
}));

let launchCodeDb: typeof import('../db/launchCodeDb')['launchCodeDb'];
const saved = { local: process.env.USE_LOCAL_DB, t: process.env.DYNAMODB_TABLE_LAUNCH_CODES };

beforeAll(async () => {
  process.env.USE_LOCAL_DB = 'false';
  delete process.env.DYNAMODB_TABLE_LAUNCH_CODES;
  vi.resetModules();
  ({ launchCodeDb } = await import('../db/launchCodeDb'));
});
afterAll(() => {
  for (const [k, v] of [['USE_LOCAL_DB', saved.local], ['DYNAMODB_TABLE_LAUNCH_CODES', saved.t]] as const)
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
beforeEach(() => { sent.length = 0; replies = []; });

const row = { codeHash: 'h1', claims: { sessionId: 's', tempUserId: 't', moduleId: 'm', currentPhase: 1 }, createdAt: 'T', ttl: 9 };

describe('launchCodeDb on DynamoDB', () => {
  it('writes a code only if its hash is new, to cap-launch-codes by default', async () => {
    await launchCodeDb.put(row);
    expect(sent[0].name).toBe('PutCommand');
    expect(sent[0].input.TableName).toBe('cap-launch-codes');
    expect(sent[0].input.ConditionExpression).toBe('attribute_not_exists(codeHash)');
  });

  it('takes a code with one conditional delete that returns the row', async () => {
    replies = [() => ({ Attributes: row })];
    expect(await launchCodeDb.take('h1')).toEqual(row);
    expect(sent[0].name).toBe('DeleteCommand');
    expect(sent[0].input).toMatchObject({
      Key: { codeHash: 'h1' }, ConditionExpression: 'attribute_exists(codeHash)', ReturnValues: 'ALL_OLD',
    });
  });

  it('answers null for a code already taken, and passes other errors on', async () => {
    replies = [() => { throw Object.assign(new Error('no'), { name: 'ConditionalCheckFailedException' }); }];
    expect(await launchCodeDb.take('h1')).toBeNull();
    replies = [() => { throw Object.assign(new Error('down'), { name: 'ServiceUnavailable' }); }];
    await expect(launchCodeDb.take('h1')).rejects.toThrow('down');
  });
});
