/**
 * adminUserDb.ts — the accounts of the people who use the admin app, one item per person.
 *
 * PK: email (lower-case). The table (DYNAMODB_TABLE_ADMIN_USERS, default cap-admin-users) is
 * read and written only by the ADMIN function; the student function has no use for it.
 *
 * An item holds the person's roles and whether the account is active. It also holds the state of
 * their one pending sign-in code (a keyed hash, never the code itself, with an expiry and a
 * count of wrong tries). Those fields live on the item, not in a table of their own, so a code
 * can only exist for a person who has an account, and nothing is stored for an unknown address.
 * No route returns the code fields (see accountService.toPublic).
 *
 * When USE_LOCAL_DB=true this delegates to the JSON-file store in localStore.ts.
 */
import { GetCommand, PutCommand, UpdateCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { makeDocClient } from './ddbClient';
import { USE_LOCAL_DB } from '../config/env';
import { localAdminUserDb } from './localStore';
import type { AdminRole } from '../services/identity/adminToken';

export interface AdminUser {
  email:         string;
  roles:         AdminRole[];
  active:        boolean;
  createdAt:     string;
  createdBy:     string;
  updatedAt?:    string;
  updatedBy?:    string;
  lastSignInAt?: string;
  // The pending sign-in code. Never returned by any route.
  codeHash?:      string;
  codeExpiresAt?: number;   // epoch ms
  codeSentAt?:    number;   // epoch ms
  codeAttempts?:  number;
}

/** What an update may do. Every update also requires that the account exists. */
export interface AdminUserPatch {
  set?:    Partial<AdminUser>;
  remove?: (keyof AdminUser)[];
  add?:    { codeAttempts?: number };
  /** Apply only if these fields still hold these values (used to spend a code exactly once). */
  onlyIf?: Partial<AdminUser>;
}

export interface AdminUserStore {
  get(email: string): Promise<AdminUser | null>;
  /** Create; returns false (and changes nothing) if the address already has an account. */
  create(user: AdminUser): Promise<boolean>;
  /** Returns the updated account, or null if it does not exist or `onlyIf` no longer holds. */
  update(email: string, patch: AdminUserPatch): Promise<AdminUser | null>;
  list(): Promise<AdminUser[]>;
}

const ddb   = makeDocClient();
const TABLE = process.env.DYNAMODB_TABLE_ADMIN_USERS ?? 'cap-admin-users';

const ddbAdminUserDb: AdminUserStore = {
  async get(email) {
    const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { email } }));
    return (r.Item as AdminUser | undefined) ?? null;
  },

  async create(user) {
    try {
      await ddb.send(new PutCommand({
        TableName: TABLE, Item: user, ConditionExpression: 'attribute_not_exists(email)',
      }));
      return true;
    } catch (err: any) {
      if (err?.name === 'ConditionalCheckFailedException') return false;
      throw err;
    }
  },

  async update(email, patch) {
    const names:  Record<string, string> = {};
    const values: Record<string, unknown> = {};
    const sets: string[] = [], removes: string[] = [], adds: string[] = [], conds = ['attribute_exists(email)'];
    for (const [k, v] of Object.entries(patch.set ?? {})) {
      names[`#s_${k}`] = k; values[`:s_${k}`] = v; sets.push(`#s_${k} = :s_${k}`);
    }
    for (const k of patch.remove ?? []) { names[`#r_${k}`] = k; removes.push(`#r_${k}`); }
    for (const [k, v] of Object.entries(patch.add ?? {})) {
      names[`#a_${k}`] = k; values[`:a_${k}`] = v; adds.push(`#a_${k} :a_${k}`);
    }
    for (const [k, v] of Object.entries(patch.onlyIf ?? {})) {
      names[`#c_${k}`] = k; values[`:c_${k}`] = v; conds.push(`#c_${k} = :c_${k}`);
    }
    const expr = [
      sets.length    ? `SET ${sets.join(', ')}`       : '',
      removes.length ? `REMOVE ${removes.join(', ')}` : '',
      adds.length    ? `ADD ${adds.join(', ')}`       : '',
    ].filter(Boolean).join(' ');
    try {
      const r = await ddb.send(new UpdateCommand({
        TableName: TABLE, Key: { email },
        UpdateExpression: expr,
        ConditionExpression: conds.join(' AND '),
        ExpressionAttributeNames: names,
        ...(Object.keys(values).length ? { ExpressionAttributeValues: values } : {}),
        ReturnValues: 'ALL_NEW',
      }));
      return (r.Attributes as AdminUser | undefined) ?? null;
    } catch (err: any) {
      if (err?.name === 'ConditionalCheckFailedException') return null;
      throw err;
    }
  },

  // Every page: a scan returns at most about 1 MB. The table is small, but never assume one page.
  async list() {
    const items: AdminUser[] = [];
    let startKey: Record<string, any> | undefined;
    do {
      const r = await ddb.send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey: startKey }));
      items.push(...((r.Items ?? []) as AdminUser[]));
      startKey = r.LastEvaluatedKey;
    } while (startKey);
    return items;
  },
};

export const adminUserDb: AdminUserStore = USE_LOCAL_DB ? localAdminUserDb : ddbAdminUserDb;
