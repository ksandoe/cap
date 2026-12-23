/**
 * bindingDb.ts — which CAP activity each Canvas placement (resource link) opens (task A7,
 * docs/decisions/2026-12-activity-binding.md).
 *
 * PK: platformKey = iss | deployment_id      SK: linkKey = context_id | resource_link_id
 * (each part URI-encoded, so a "|" inside an identifier cannot make two keys collide, and no
 * key from a launch can start with "#").
 *
 * Three kinds of row share the table:
 *   - a PLACEMENT row per Canvas assignment seen at a verified launch: titles, times, and once
 *     bound, the activity;
 *   - a LOCK row per (course, activity) that is bound, linkKey = "#activity|<context>|<activity>",
 *     holding the placement that has it. Locks make "one assignment per activity in a course"
 *     hold even when two people choose at once: a bind writes the placement and its lock in one
 *     transaction, and the lock's condition refuses a second holder;
 *   - a TEST COURSE row per course an admin has marked as a test course, linkKey =
 *     "#test|<context>" (docs/decisions/2026-12-test-mode.md). Absent means production rules.
 *
 * Rows hold no learner data. Table DYNAMODB_TABLE_ACTIVITY_BINDINGS (default
 * cap-activity-bindings). When USE_LOCAL_DB=true this delegates to localStore.ts.
 */
import { GetCommand, UpdateCommand, QueryCommand, ScanCommand, TransactWriteCommand, PutCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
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

export interface Titles { contextTitle?: string; resourceLinkTitle?: string }

/** ok; not_found (no such placement, when it must exist); already_bound (setup on a bound
 *  placement); conflict (the placement changed meanwhile); taken (the activity is bound to
 *  another assignment in the same course). */
export type BindResult = 'ok' | 'not_found' | 'already_bound' | 'conflict' | 'taken';

export interface BindOptions {
  /** Admin: the placement must already exist. Setup at launch creates it if a write failed earlier. */
  mustExist: boolean;
  /** Setup at launch: refuse if the placement already has an activity. */
  onlyIfUnbound: boolean;
  /** Titles to store if the row is created here. */
  titles?: Titles;
}

export interface TestCourse {
  platformKey: string;
  linkKey: string;          // "#test|<context>"
  testCourse: true;
  contextTitle?: string;
  setAt: string;
  setBy: string;
}

export interface BindingStore {
  get(platformKey: string, linkKey: string): Promise<ActivityBinding | null>;
  /** Record (or refresh) a placement seen at launch without a binding. Never touches activityId. */
  noteSeen(platformKey: string, linkKey: string, titles: Titles, now: string): Promise<void>;
  bind(platformKey: string, linkKey: string, activityId: string, by: string, now: string, opts: BindOptions): Promise<BindResult>;
  /** Remove a placement's activity (it becomes unbound again). False if no such placement exists. */
  unbind(platformKey: string, linkKey: string, by: string, now: string): Promise<boolean>;
  /** Placements only, never locks. */
  list(): Promise<ActivityBinding[]>;
  /** Placements in one course (same platform and context), never locks. */
  listForContext(platformKey: string, contextPart: string): Promise<ActivityBinding[]>;
  /** The course's test-course row, or null (production rules). */
  getTestCourse(platformKey: string, contextPart: string): Promise<TestCourse | null>;
  /** Mark a course as a test course (on) or remove the mark (off). */
  setTestCourse(platformKey: string, contextPart: string, on: boolean, by: string, now: string, contextTitle?: string): Promise<void>;
  listTestCourses(): Promise<TestCourse[]>;
}

export const LOCK_PREFIX = '#activity|';
export const contextPart = (linkKey: string) => linkKey.split('|')[0];
export const lockKey = (linkKey: string, activityId: string) =>
  `${LOCK_PREFIX}${contextPart(linkKey)}|${encodeURIComponent(activityId)}`;
/** Any row that is not a placement (locks and test-course marks). */
export const isLock = (r: { linkKey: string }) => r.linkKey.startsWith('#');
export const TEST_COURSE_PREFIX = '#test|';
export const testCourseKey = (contextPart: string) => `${TEST_COURSE_PREFIX}${contextPart}`;

const ddb   = makeDocClient();
const TABLE = process.env.DYNAMODB_TABLE_ACTIVITY_BINDINGS ?? 'cap-activity-bindings';

const isConditionFailure = (e: unknown) => (e as any)?.name === 'ConditionalCheckFailedException';
const cancelReasons = (e: unknown): string[] =>
  (e as any)?.name === 'TransactionCanceledException'
    ? ((e as any).CancellationReasons ?? []).map((r: any) => r?.Code ?? 'None')
    : [];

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

  async bind(platformKey, linkKey, activityId, by, now, opts) {
    const current = await ddbBindingDb.get(platformKey, linkKey);
    if (!current && opts.mustExist) return 'not_found';
    if (current?.activityId && opts.onlyIfUnbound) return 'already_bound';
    const old = current?.activityId;
    if (old === activityId) return 'ok';

    // The placement must still be as we read it (absent, unbound, or bound to `old`).
    const cond = !current ? 'attribute_not_exists(linkKey)'
      : old ? 'activityId = :old' : 'attribute_exists(linkKey) AND attribute_not_exists(activityId)';
    const values: Record<string, unknown> = { ':a': activityId, ':now': now, ':by': by };
    if (old) values[':old'] = old;
    const sets = ['activityId = :a', 'boundAt = :now', 'boundBy = :by'];
    const names: Record<string, string> = {};
    if (!current) {
      sets.push('firstSeenAt = :now', 'lastSeenAt = :now');
      if (opts.titles?.contextTitle)      { sets.push('#ct = :ct'); names['#ct'] = 'contextTitle';      values[':ct'] = opts.titles.contextTitle; }
      if (opts.titles?.resourceLinkTitle) { sets.push('#rt = :rt'); names['#rt'] = 'resourceLinkTitle'; values[':rt'] = opts.titles.resourceLinkTitle; }
    }
    const items: any[] = [
      { Update: {
        TableName: TABLE, Key: { platformKey, linkKey }, ConditionExpression: cond,
        UpdateExpression: 'SET ' + sets.join(', '), ExpressionAttributeValues: values,
        ...(Object.keys(names).length ? { ExpressionAttributeNames: names } : {}),
      } },
      { Put: {
        TableName: TABLE, Item: { platformKey, linkKey: lockKey(linkKey, activityId), holder: linkKey },
        ConditionExpression: 'attribute_not_exists(linkKey) OR holder = :lk',
        ExpressionAttributeValues: { ':lk': linkKey },
      } },
    ];
    // Free the old activity's lock, but only if this placement holds it.
    if (old) items.push({ Delete: {
      TableName: TABLE, Key: { platformKey, linkKey: lockKey(linkKey, old) },
      ConditionExpression: 'attribute_not_exists(linkKey) OR holder = :lk',
      ExpressionAttributeValues: { ':lk': linkKey },
    } });
    try {
      await ddb.send(new TransactWriteCommand({ TransactItems: items }));
      return 'ok';
    } catch (e) {
      const reasons = cancelReasons(e);
      if (reasons[1] === 'ConditionalCheckFailed') return 'taken';
      if (reasons[0] === 'ConditionalCheckFailed') return 'conflict';
      throw e;
    }
  },

  async unbind(platformKey, linkKey, by, now) {
    const current = await ddbBindingDb.get(platformKey, linkKey);
    if (!current) return false;
    const items: any[] = [{ Update: {
      TableName: TABLE, Key: { platformKey, linkKey },
      ConditionExpression: 'attribute_exists(linkKey)',
      UpdateExpression: 'REMOVE activityId SET boundAt = :now, boundBy = :by',
      ExpressionAttributeValues: { ':now': now, ':by': by },
    } }];
    if (current.activityId) items.push({ Delete: {
      TableName: TABLE, Key: { platformKey, linkKey: lockKey(linkKey, current.activityId) },
      ConditionExpression: 'attribute_not_exists(linkKey) OR holder = :lk',
      ExpressionAttributeValues: { ':lk': linkKey },
    } });
    try {
      await ddb.send(new TransactWriteCommand({ TransactItems: items }));
      return true;
    } catch (e) { if (isConditionFailure(e) || cancelReasons(e).length) return false; throw e; }
  },

  async list() {
    const items: ActivityBinding[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await ddb.send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey: start }));
      items.push(...((r.Items ?? []) as ActivityBinding[]));
      start = r.LastEvaluatedKey;
    } while (start);
    return items.filter(r => !isLock(r));
  },

  async listForContext(platformKey, ctx) {
    const items: ActivityBinding[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await ddb.send(new QueryCommand({
        TableName: TABLE, ExclusiveStartKey: start,
        KeyConditionExpression: 'platformKey = :p AND begins_with(linkKey, :c)',
        ExpressionAttributeValues: { ':p': platformKey, ':c': `${ctx}|` },
      }));
      items.push(...((r.Items ?? []) as ActivityBinding[]));
      start = r.LastEvaluatedKey;
    } while (start);
    return items;
  },

  async getTestCourse(platformKey, ctx) {
    const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { platformKey, linkKey: testCourseKey(ctx) } }));
    return r.Item?.testCourse === true ? (r.Item as TestCourse) : null;
  },

  async setTestCourse(platformKey, ctx, on, by, now, contextTitle) {
    if (!on) {
      await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { platformKey, linkKey: testCourseKey(ctx) } }));
      return;
    }
    await ddb.send(new PutCommand({ TableName: TABLE, Item: {
      platformKey, linkKey: testCourseKey(ctx), testCourse: true, setAt: now, setBy: by,
      ...(contextTitle ? { contextTitle } : {}),
    } }));
  },

  async listTestCourses() {
    const items: TestCourse[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await ddb.send(new ScanCommand({
        TableName: TABLE, ExclusiveStartKey: start,
        FilterExpression: 'begins_with(linkKey, :t) AND testCourse = :y',
        ExpressionAttributeValues: { ':t': TEST_COURSE_PREFIX, ':y': true },
      }));
      items.push(...((r.Items ?? []) as TestCourse[]));
      start = r.LastEvaluatedKey;
    } while (start);
    return items;
  },
};

export const bindingDb: BindingStore = USE_LOCAL_DB ? (localBindingDb as BindingStore) : ddbBindingDb;
