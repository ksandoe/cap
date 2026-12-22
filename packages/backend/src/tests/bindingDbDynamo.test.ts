/**
 * bindingDb on DynamoDB (A7): the transactions that keep "one assignment per activity in a
 * course" true when two people choose at once. The local JSON store runs the same rules in
 * memory; only a test that fakes the DynamoDB client sees the conditions DynamoDB is sent.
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

let db: typeof import('../db/bindingDb');
const saved = { local: process.env.USE_LOCAL_DB, table: process.env.DYNAMODB_TABLE_ACTIVITY_BINDINGS };

beforeAll(async () => {
  process.env.USE_LOCAL_DB = 'false';
  process.env.DYNAMODB_TABLE_ACTIVITY_BINDINGS = 'cap-activity-bindings';
  vi.resetModules();
  db = await import('../db/bindingDb');
});
afterAll(() => {
  if (saved.local === undefined) delete process.env.USE_LOCAL_DB; else process.env.USE_LOCAL_DB = saved.local;
  if (saved.table === undefined) delete process.env.DYNAMODB_TABLE_ACTIVITY_BINDINGS; else process.env.DYNAMODB_TABLE_ACTIVITY_BINDINGS = saved.table;
});
beforeEach(() => { sent.length = 0; replies = []; });

const PK = 'iss|dep';
const LK = 'course|link';
const NOW = '2026-12-22T00:00:00.000Z';
const get = (item?: any) => () => (item ? { Item: item } : {});
const cancelled = (...codes: string[]) => () => {
  throw Object.assign(new Error('cancelled'), { name: 'TransactionCanceledException', CancellationReasons: codes.map(Code => ({ Code })) });
};
const transact = () => sent.find(s => s.name === 'TransactWriteCommand')!.input.TransactItems;

describe('bind', () => {
  it('writes a new placement and its course lock in one transaction', async () => {
    replies = [get()];
    expect(await db.bindingDb.bind(PK, LK, 'sim-sales', 'canvas-setup', NOW,
      { mustExist: false, onlyIfUnbound: true, titles: { resourceLinkTitle: 'Sales' } })).toBe('ok');
    const [upd, put, ...rest] = transact();
    expect(rest).toHaveLength(0);
    expect(upd.Update.Key).toEqual({ platformKey: PK, linkKey: LK });
    expect(upd.Update.ConditionExpression).toBe('attribute_not_exists(linkKey)');
    expect(upd.Update.ExpressionAttributeValues[':rt']).toBe('Sales');
    expect(put.Put.Item).toEqual({ platformKey: PK, linkKey: '#activity|course|sim-sales', holder: LK });
    expect(put.Put.ConditionExpression).toBe('attribute_not_exists(linkKey) OR holder = :lk');
    expect(put.Put.ExpressionAttributeValues).toEqual({ ':lk': LK });
  });

  it('requires a seen placement to still be unbound', async () => {
    replies = [get({ platformKey: PK, linkKey: LK })];
    await db.bindingDb.bind(PK, LK, 'sim-sales', 'x', NOW, { mustExist: true, onlyIfUnbound: false });
    expect(transact()[0].Update.ConditionExpression).toBe('attribute_exists(linkKey) AND attribute_not_exists(activityId)');
  });

  it('moves the lock when re-binding: still bound to the old activity, old lock freed only if held', async () => {
    replies = [get({ platformKey: PK, linkKey: LK, activityId: 'old-act' })];
    expect(await db.bindingDb.bind(PK, LK, 'new-act', 'staff', NOW, { mustExist: true, onlyIfUnbound: false })).toBe('ok');
    const [upd, put, del] = transact();
    expect(upd.Update.ConditionExpression).toBe('activityId = :old');
    expect(upd.Update.ExpressionAttributeValues[':old']).toBe('old-act');
    expect(put.Put.Item.linkKey).toBe('#activity|course|new-act');
    expect(del.Delete.Key).toEqual({ platformKey: PK, linkKey: '#activity|course|old-act' });
    expect(del.Delete.ConditionExpression).toBe('attribute_not_exists(linkKey) OR holder = :lk');
  });

  it('reports a lock held by another assignment as taken, and a changed placement as a conflict', async () => {
    replies = [get(), cancelled('None', 'ConditionalCheckFailed')];
    expect(await db.bindingDb.bind(PK, LK, 'a', 'x', NOW, { mustExist: false, onlyIfUnbound: true })).toBe('taken');
    replies = [get(), cancelled('ConditionalCheckFailed', 'None')];
    expect(await db.bindingDb.bind(PK, LK, 'a', 'x', NOW, { mustExist: false, onlyIfUnbound: true })).toBe('conflict');
    replies = [get(), () => { throw Object.assign(new Error('down'), { name: 'InternalServerError' }); }];
    await expect(db.bindingDb.bind(PK, LK, 'a', 'x', NOW, { mustExist: false, onlyIfUnbound: true })).rejects.toThrow('down');
  });

  it('writes nothing when the answer is known from the read', async () => {
    replies = [get()];
    expect(await db.bindingDb.bind(PK, LK, 'a', 'x', NOW, { mustExist: true, onlyIfUnbound: false })).toBe('not_found');
    replies = [get({ platformKey: PK, linkKey: LK, activityId: 'a' })];
    expect(await db.bindingDb.bind(PK, LK, 'b', 'x', NOW, { mustExist: false, onlyIfUnbound: true })).toBe('already_bound');
    replies = [get({ platformKey: PK, linkKey: LK, activityId: 'a' })];
    expect(await db.bindingDb.bind(PK, LK, 'a', 'x', NOW, { mustExist: true, onlyIfUnbound: false })).toBe('ok');
    expect(sent.some(s => s.name === 'TransactWriteCommand')).toBe(false);
  });
});

describe('unbind', () => {
  it('removes the activity and frees the lock it holds, in one transaction', async () => {
    replies = [get({ platformKey: PK, linkKey: LK, activityId: 'a' })];
    expect(await db.bindingDb.unbind(PK, LK, 'staff', NOW)).toBe(true);
    const [upd, del] = transact();
    expect(upd.Update.UpdateExpression).toMatch(/^REMOVE activityId/);
    expect(del.Delete.Key).toEqual({ platformKey: PK, linkKey: '#activity|course|a' });
    expect(del.Delete.ConditionExpression).toBe('attribute_not_exists(linkKey) OR holder = :lk');
  });
});

describe('list and listForContext', () => {
  it('never return lock rows; the course query stays inside the course', async () => {
    replies = [() => ({ Items: [{ platformKey: PK, linkKey: LK }, { platformKey: PK, linkKey: '#activity|course|a', holder: LK }] })];
    expect((await db.bindingDb.list()).map(r => r.linkKey)).toEqual([LK]);
    replies = [() => ({ Items: [{ platformKey: PK, linkKey: LK }], LastEvaluatedKey: { k: 1 } }), () => ({ Items: [] })];
    await db.bindingDb.listForContext(PK, 'course');
    const q = sent.filter(s => s.name === 'QueryCommand');
    expect(q).toHaveLength(2);
    expect(q[0].input.KeyConditionExpression).toBe('platformKey = :p AND begins_with(linkKey, :c)');
    expect(q[0].input.ExpressionAttributeValues).toEqual({ ':p': PK, ':c': 'course|' });
    expect(q[1].input.ExclusiveStartKey).toEqual({ k: 1 });
  });
});
