/**
 * completionDb.ts — DynamoDB access layer for completion records (task B3,
 * docs/decisions/2026-11-launch-and-grade-return.md §9).
 *
 * One durable record per learner × activity, written at launch and at
 * completion, holding the grade-post state and everything needed to retry a
 * post after the session record is deleted. Unlike cap-sessions these records
 * are NOT deleted on completion — they carry a TTL measured in days.
 *
 * PK: learnerKey (the opaque HMAC-of-iss+sub, same value sessions store as
 *     canvasUuid)
 * SK: activityId (today the moduleId; after A7, the resource-link binding's
 *     activity)
 *
 * Server-side only: `posting` holds the raw LTI sub and the line item
 * address. No route may return it to a browser — admin views strip it.
 *
 * When USE_LOCAL_DB=true, delegates to the JSON-file store in
 * localStore.ts so local dev works without AWS.
 */
import {
  GetCommand, PutCommand, DeleteCommand,
  UpdateCommand, ScanCommand,
} from '@aws-sdk/lib-dynamodb';
import { makeDocClient } from './ddbClient';
import { USE_LOCAL_DB }   from '../config/env';
import { localCompletionDb } from './localStore';

const ddb   = makeDocClient();
const TABLE = process.env.DYNAMODB_TABLE_COMPLETIONS!;

const ddbCompletionDb = {
  async get(learnerKey: string, activityId: string) {
    const r = await ddb.send(new GetCommand({
      TableName: TABLE, Key: { learnerKey, activityId },
    }));
    return r.Item ?? null;
  },

  async put(record: Record<string, unknown>) {
    await ddb.send(new PutCommand({ TableName: TABLE, Item: record }));
  },

  async update(learnerKey: string, activityId: string, updates: Record<string, unknown>) {
    const keys   = Object.keys(updates);
    const expr   = 'SET ' + keys.map(k => `#${k} = :${k}`).join(', ');
    const names  = Object.fromEntries(keys.map(k => [`#${k}`, k]));
    const values = Object.fromEntries(keys.map(k => [`:${k}`, updates[k]]));
    await ddb.send(new UpdateCommand({
      TableName: TABLE, Key: { learnerKey, activityId },
      UpdateExpression: expr,
      ExpressionAttributeNames:  names,
      ExpressionAttributeValues: values,
    }));
  },

  /**
   * The first completion of a survey wins (WP7 §5a). Marks the record completed and stores the
   * winning ticket's hash, only if no ticket has claimed it yet. Returns 'won' only to the one
   * call whose write succeeded, 'same' when the winning ticket asks again, 'other' otherwise.
   */
  async claimSurveyCompletion(learnerKey: string, activityId: string, ticketHash: string, at: string, ttl: number) {
    try {
      await ddb.send(new UpdateCommand({
        TableName: TABLE, Key: { learnerKey, activityId },
        // Not yet claimed by a ticket, and not completed some other way (such as a later admin action).
        ConditionExpression: 'attribute_not_exists(surveyTicketHash) AND (attribute_not_exists(#s) OR #s <> :c)',
        UpdateExpression: 'SET #s = :c, surveyTicketHash = :h, completedAt = :at, updatedAt = :at, lastResult = :r, #ttl = :ttl',
        ExpressionAttributeNames: { '#s': 'status', '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':c': 'completed', ':h': ticketHash, ':at': at, ':r': { score: 1, badgeAwarded: false }, ':ttl': ttl },
      }));
      return 'won' as const;
    } catch (e) {
      if ((e as any)?.name !== 'ConditionalCheckFailedException') throw e;
      const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { learnerKey, activityId }, ConsistentRead: true }));
      return r.Item?.surveyTicketHash === ticketHash ? 'same' as const : 'other' as const;
    }
  },

  /** Remove one record (the lifecycle test activity's reset). */
  async delete(learnerKey: string, activityId: string) {
    await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { learnerKey, activityId } }));
  },

  // Records that still owe Canvas a grade. Scan is fine at pilot scale, but it must read
  // EVERY page: a scan returns at most about 1 MB and applies the filter afterwards, so one
  // page would silently drop the owed grades beyond the first thousand or so records.
  async listNeedingGrade() {
    const items: Record<string, any>[] = [];
    let startKey: Record<string, any> | undefined;
    do {
      const r = await ddb.send(new ScanCommand({
        TableName: TABLE,
        FilterExpression: 'gradeState = :pending OR gradeState = :failed',
        ExpressionAttributeValues: { ':pending': 'pending', ':failed': 'failed' },
        ExclusiveStartKey: startKey,
      }));
      items.push(...(r.Items ?? []));
      startKey = r.LastEvaluatedKey;
    } while (startKey);
    return items;
  },
};

export const completionDb = USE_LOCAL_DB ? localCompletionDb : ddbCompletionDb;
