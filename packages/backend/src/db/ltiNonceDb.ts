/**
 * ltiNonceDb.ts — remembers which launch nonces have been used, so a launch cannot be replayed.
 *
 * PK: nonce (stored as its SHA-256, not the value). TTL attribute: ttl (epoch seconds). The table
 * (DYNAMODB_TABLE_LTI_NONCES, default cap-lti-nonces) is written only by the STUDENT function, at
 * launch. A row only has to outlive the state that carried the nonce (services/lti/
 * launchVerification.ts), after which DynamoDB's time-to-live removes it.
 *
 * When USE_LOCAL_DB=true this delegates to the JSON-file store in localStore.ts.
 */
import { createHash } from 'crypto';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { makeDocClient } from './ddbClient';
import { USE_LOCAL_DB } from '../config/env';
import { localLtiNonceDb } from './localStore';

export interface LtiNonceStore {
  /** Record the nonce as used. True the first time; false if it was already used (a replay). */
  consume(nonce: string, expiresAtEpochSeconds: number): Promise<boolean>;
}

export const nonceKey = (nonce: string) => createHash('sha256').update(nonce).digest('hex');

const ddb   = makeDocClient();
const TABLE = process.env.DYNAMODB_TABLE_LTI_NONCES ?? 'cap-lti-nonces';

const ddbLtiNonceDb: LtiNonceStore = {
  async consume(nonce, ttl) {
    try {
      await ddb.send(new PutCommand({
        TableName: TABLE,
        Item: { nonce: nonceKey(nonce), ttl },
        ConditionExpression: 'attribute_not_exists(nonce)',
      }));
      return true;
    } catch (err: any) {
      if (err?.name === 'ConditionalCheckFailedException') return false;
      throw err;
    }
  },
};

export const ltiNonceDb: LtiNonceStore = USE_LOCAL_DB ? localLtiNonceDb : ddbLtiNonceDb;
