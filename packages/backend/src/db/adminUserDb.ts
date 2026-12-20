/**
 * adminUserDb.ts — the accounts of the people who use the admin app, one item per person.
 *
 * PK: email (lower-case). The table (DYNAMODB_TABLE_ADMIN_USERS, default cap-admin-users) is
 * read and written only by the ADMIN function; the student function has no use for it.
 *
 * An item holds the person's roles and whether the account is active. WHO a person is comes from
 * Amazon Cognito (services/identity/cognito.ts); WHAT they may do comes from here, read on every
 * request, so removing a role or disabling an account works at once.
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
}

export interface AdminUserStore {
  get(email: string): Promise<AdminUser | null>;
  /** Create; returns false (and changes nothing) if the address already has an account. */
  create(user: AdminUser): Promise<boolean>;
  /** Change fields of an existing account; returns the updated account, or null if there is none. */
  update(email: string, patch: { set: Partial<AdminUser> }): Promise<AdminUser | null>;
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

  async update(email, { set }) {
    const keys = Object.keys(set);
    if (!keys.length) return this.get(email);
    try {
      const r = await ddb.send(new UpdateCommand({
        TableName: TABLE, Key: { email },
        UpdateExpression: 'SET ' + keys.map(k => `#${k} = :${k}`).join(', '),
        ConditionExpression: 'attribute_exists(email)',
        ExpressionAttributeNames:  Object.fromEntries(keys.map(k => [`#${k}`, k])),
        ExpressionAttributeValues: Object.fromEntries(keys.map(k => [`:${k}`, (set as any)[k]])),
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
