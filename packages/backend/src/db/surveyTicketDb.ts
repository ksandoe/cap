/**
 * surveyTicketDb.ts — one-time tickets that hand a student to the consent survey and let
 * Qualtrics ask, server to server, whose response it is (work package 7, S3;
 * docs/decisions/2026-12-survey-launch.md §3–4).
 *
 * PK: ticketHash = SHA-256 (hex) of the ticket. The ticket itself is never stored: it travels
 * only in the survey address and back in Qualtrics' calls. A row holds the learner key, the
 * activity, the session that issued it, when, and `ttl` (DynamoDB time to live, seconds).
 * DynamoDB deletes expired rows late (up to about two days), so readers check `ttl` themselves.
 *
 * Table DYNAMODB_TABLE_SURVEY_TICKETS (default cap-survey-tickets). When USE_LOCAL_DB=true this
 * delegates to localStore.ts.
 */
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { makeDocClient } from './ddbClient';
import { USE_LOCAL_DB } from '../config/env';
import { localSurveyTicketDb } from './localStore';

export interface SurveyTicket {
  ticketHash: string;
  learnerKey: string;
  activityId: string;
  sessionId:  string;
  createdAt:  string;
  ttl:        number;
}

const ddb   = makeDocClient();
const TABLE = process.env.DYNAMODB_TABLE_SURVEY_TICKETS ?? 'cap-survey-tickets';

const ddbSurveyTicketDb = {
  async put(row: SurveyTicket): Promise<void> {
    await ddb.send(new PutCommand({ TableName: TABLE, Item: row, ConditionExpression: 'attribute_not_exists(ticketHash)' }));
  },
  async get(ticketHash: string): Promise<SurveyTicket | null> {
    const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { ticketHash } }));
    return (r.Item as SurveyTicket) ?? null;
  },
};

export const surveyTicketDb: typeof ddbSurveyTicketDb =
  USE_LOCAL_DB ? (localSurveyTicketDb as unknown as typeof ddbSurveyTicketDb) : ddbSurveyTicketDb;
