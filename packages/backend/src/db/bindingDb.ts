/**
 * bindingDb.ts — which CAP activity each Canvas placement (resource link) opens (task A7,
 * docs/decisions/2026-11-launch-and-grade-return.md §10).
 *
 * PK: platformKey = iss | deployment_id      SK: linkKey = context_id | resource_link_id
 * (each part URI-encoded, so a "|" inside an identifier cannot make two keys collide).
 *
 * A row is created the first time a VERIFIED launch arrives from a placement that has no
 * activity yet ("seen"), carrying the course and assignment titles Canvas sent, so a staff
 * member can recognise it in the admin app and choose its activity ("bound"). Rows hold no
 * learner data: only Canvas placement identifiers, titles, times and the staff action.
 *
 * Table DYNAMODB_TABLE_ACTIVITY_BINDINGS (default cap-activity-bindings). The student function
 * reads it and records seen placements; the admin function lists, binds and unbinds.
 * When USE_LOCAL_DB=true this delegates to the JSON-file store in localStore.ts.
 */
import { GetCommand, UpdateCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { makeDocClient } from './ddbClient';
import { USE_LOCAL_DB } from '../config/env';
import { localBindingDb } from './localStore';

export interface ActivityBinding {
  platformKey: string;
  linkKey: string;
  activityId?: string;
  contextTitle?: string;
  resourceLinkTitle?: string;
  firstSeenAt?: string;
  lastSeenAt?: string;
  boundAt?: string;
  boundBy?: string;
}

export interface BindingStore {
  get(platformKey: string, linkKey: string): Promise<ActivityBinding | null>;
  /** Record (or refresh) a placement seen at launch without a binding. Never touches activityId. */
  noteSeen(platformKey: string, linkKey: string, titles: { contextTitle?: string; resourceLinkTitle?: string }, now: string): Promise<void>;
  /** Bind a placement that has been seen. False if no such placement exists. */
  bind(platformKey: string, linkKey: string, activityId: string, by: string, now: string): Promise<boolean>;
  /** Remove a placement's activity (it becomes "seen" again). False if no such placement exists. */
  unbind(platformKey: string, linkKey: string, by: string, now: string): Promise<boolean>;
  list(): Promise<ActivityBinding[]>;
}

const ddb   = makeDocClient();
const TABLE = process.env.DYNAMODB_TABLE_ACTIVITY_BINDINGS ?? 'cap-activity-bindings';

const isConditionFailure = (e: unknown) => (e as any)?.name === 'ConditionalCheckFailedException';

const ddbBindingDb: BindingStore = {
  async get(platformKey, linkKey) {
    const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { platformKey, linkKey } }));
    return (r.Item as ActivityBinding) ?? null;
  },

  async noteSeen(platformKey, linkKey, titles, now) {
    const names: Record<string, string> = { '#first': 'firstSeenAt', '#last': 'lastSeenAt' };
    const values: Record<string, unknown> = { ':now': now };
    const sets = ['#first = if_not_exists(#first, :now)', '#last = :now'];
    if (titles.contextTitle !== undefined)      { names['#ct'] = 'contextTitle';      values[':ct'] = titles.contextTitle;      sets.push('#ct = :ct'); }
    if (titles.resourceLinkTitle !== undefined) { names['#rt'] = 'resourceLinkTitle'; values[':rt'] = titles.resourceLinkTitle; sets.push('#rt = :rt'); }
    await ddb.send(new UpdateCommand({
      TableName: TABLE, Key: { platformKey, linkKey },
      UpdateExpression: 'SET ' + sets.join(', '),
      ExpressionAttributeNames: names, ExpressionAttributeValues: values,
    }));
  },

  async bind(platformKey, linkKey, activityId, by, now) {
    try {
      await ddb.send(new UpdateCommand({
        TableName: TABLE, Key: { platformKey, linkKey },
        ConditionExpression: 'attribute_exists(linkKey)',
        UpdateExpression: 'SET activityId = :a, boundAt = :now, boundBy = :by',
        ExpressionAttributeValues: { ':a': activityId, ':now': now, ':by': by },
      }));
      return true;
    } catch (e) { if (isConditionFailure(e)) return false; throw e; }
  },

  async unbind(platformKey, linkKey, by, now) {
    try {
      await ddb.send(new UpdateCommand({
        TableName: TABLE, Key: { platformKey, linkKey },
        ConditionExpression: 'attribute_exists(linkKey)',
        UpdateExpression: 'REMOVE activityId SET boundAt = :now, boundBy = :by',
        ExpressionAttributeValues: { ':now': now, ':by': by },
      }));
      return true;
    } catch (e) { if (isConditionFailure(e)) return false; throw e; }
  },

  async list() {
    const items: ActivityBinding[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await ddb.send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey: start }));
      items.push(...((r.Items ?? []) as ActivityBinding[]));
      start = r.LastEvaluatedKey;
    } while (start);
    return items;
  },
};

export const bindingDb: BindingStore = USE_LOCAL_DB ? (localBindingDb as BindingStore) : ddbBindingDb;
