/**
 * launchCodeDb.ts — one-time launch codes (work package 6, A3).
 *
 * A launch, and the landing page's "open in a new tab" button, put a short random code in the
 * address instead of the session token. The student app exchanges the code once for the token.
 *
 * PK: codeHash = SHA-256 (hex) of the code. The code itself is never stored. A row holds the
 * session token's claims (no token, no secret), when it was made, and `ttl` (DynamoDB time to
 * live, seconds). DynamoDB deletes expired rows late, so `take` checks `ttl` itself.
 *
 * `take` deletes the row and returns what it held, in one conditional call, so a code works
 * once even when two requests race.
 *
 * Table DYNAMODB_TABLE_LAUNCH_CODES (default cap-launch-codes). When USE_LOCAL_DB=true this
 * delegates to localStore.ts.
 */
import { DeleteCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { makeDocClient } from './ddbClient';
import { USE_LOCAL_DB } from '../config/env';
import { localLaunchCodeDb } from './localStore';
import type { SessionTokenPayload } from '../services/identity/sessionToken';

export interface LaunchCodeRow {
  codeHash:  string;
  claims:    SessionTokenPayload;
  createdAt: string;
  ttl:       number;
}

const ddb   = makeDocClient();
const TABLE = process.env.DYNAMODB_TABLE_LAUNCH_CODES ?? 'cap-launch-codes';

const ddbLaunchCodeDb = {
  async put(row: LaunchCodeRow): Promise<void> {
    await ddb.send(new PutCommand({ TableName: TABLE, Item: row, ConditionExpression: 'attribute_not_exists(codeHash)' }));
  },
  /** Delete the row and return it, or null if there was none. */
  async take(codeHash: string): Promise<LaunchCodeRow | null> {
    try {
      const r = await ddb.send(new DeleteCommand({
        TableName: TABLE, Key: { codeHash },
        ConditionExpression: 'attribute_exists(codeHash)',
        ReturnValues: 'ALL_OLD',
      }));
      return (r.Attributes as LaunchCodeRow) ?? null;
    } catch (err: any) {
      if (err?.name === 'ConditionalCheckFailedException') return null;
      throw err;
    }
  },
};

export const launchCodeDb: typeof ddbLaunchCodeDb =
  USE_LOCAL_DB ? (localLaunchCodeDb as unknown as typeof ddbLaunchCodeDb) : ddbLaunchCodeDb;
