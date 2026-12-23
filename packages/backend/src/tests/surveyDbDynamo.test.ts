/**
 * The survey's DynamoDB writes (WP7 S3, S4): the first completion wins by a conditional write,
 * and tickets are stored by hash only, never overwritten. The local JSON store runs the same
 * rules in memory; only a fake DynamoDB client shows what DynamoDB is sent.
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

let completionDb: any;
let surveyTicketDb: typeof import('../db/surveyTicketDb')['surveyTicketDb'];
const saved = { local: process.env.USE_LOCAL_DB, c: process.env.DYNAMODB_TABLE_COMPLETIONS, t: process.env.DYNAMODB_TABLE_SURVEY_TICKETS };

beforeAll(async () => {
  process.env.USE_LOCAL_DB = 'false';
  process.env.DYNAMODB_TABLE_COMPLETIONS = 'cap-completions';
  delete process.env.DYNAMODB_TABLE_SURVEY_TICKETS;
  vi.resetModules();
  ({ completionDb } = await import('../db/completionDb'));
  ({ surveyTicketDb } = await import('../db/surveyTicketDb'));
});
afterAll(() => {
  for (const [k, v] of [['USE_LOCAL_DB', saved.local], ['DYNAMODB_TABLE_COMPLETIONS', saved.c], ['DYNAMODB_TABLE_SURVEY_TICKETS', saved.t]] as const)
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
beforeEach(() => { sent.length = 0; replies = []; });

const conditionFailed = () => () => { throw Object.assign(new Error('no'), { name: 'ConditionalCheckFailedException' }); };

describe('claimSurveyCompletion', () => {
  it('claims with one conditional update: not yet claimed and not completed another way', async () => {
    expect(await completionDb.claimSurveyCompletion('lk-1', 'survey', 'hash-a', 'T', 99)).toBe('won');
    const u = sent[0];
    expect(u.name).toBe('UpdateCommand');
    expect(u.input.Key).toEqual({ learnerKey: 'lk-1', activityId: 'survey' });
    expect(u.input.ConditionExpression).toBe('attribute_not_exists(surveyTicketHash) AND (attribute_not_exists(#s) OR #s <> :c)');
    expect(u.input.ExpressionAttributeValues).toMatchObject({ ':c': 'completed', ':h': 'hash-a', ':r': { score: 1, badgeAwarded: false } });
  });

  it('a lost claim reads the record (strongly consistent) to tell "same ticket" from "another"', async () => {
    replies = [conditionFailed(), () => ({ Item: { surveyTicketHash: 'hash-a' } })];
    expect(await completionDb.claimSurveyCompletion('lk-1', 'survey', 'hash-a', 'T', 99)).toBe('same');
    expect(sent[1].name).toBe('GetCommand');
    expect(sent[1].input.ConsistentRead).toBe(true);
    replies = [conditionFailed(), () => ({ Item: { surveyTicketHash: 'hash-a' } })];
    expect(await completionDb.claimSurveyCompletion('lk-1', 'survey', 'hash-b', 'T', 99)).toBe('other');
    replies = [conditionFailed(), () => ({ Item: { status: 'completed' } })];
    expect(await completionDb.claimSurveyCompletion('lk-1', 'survey', 'hash-b', 'T', 99)).toBe('other');
  });

  it('other errors are not swallowed', async () => {
    replies = [() => { throw Object.assign(new Error('down'), { name: 'InternalServerError' }); }];
    await expect(completionDb.claimSurveyCompletion('lk-1', 'survey', 'h', 'T', 99)).rejects.toThrow('down');
  });
});

describe('surveyTicketDb', () => {
  it('stores by hash in cap-survey-tickets and never overwrites a ticket', async () => {
    await surveyTicketDb.put({ ticketHash: 'h1', learnerKey: 'lk', activityId: 'a', sessionId: 's', createdAt: 'T', ttl: 1 });
    expect(sent[0].input.TableName).toBe('cap-survey-tickets');
    expect(sent[0].input.ConditionExpression).toBe('attribute_not_exists(ticketHash)');
    replies = [() => ({ Item: { ticketHash: 'h1' } })];
    expect(await surveyTicketDb.get('h1')).toEqual({ ticketHash: 'h1' });
    expect(sent[1].input.Key).toEqual({ ticketHash: 'h1' });
  });
});
