/**
 * answerKeyDb.ts — the correct answers to an activity's checkpoints
 * (docs/decisions/2027-01-sap-webgui-activities.md).
 *
 * Kept apart from the recipe on purpose: the recipe goes to the browser (GET /recipe/:id) and
 * into the AI conversation, and an answer key must reach neither. Only the checkpoint route
 * (services/activity/checkpoints.ts) and the activity catalog (is every checkpoint answered?)
 * read this table, and nothing returns it to a student.
 *
 * PK: moduleId (the recipe's module). Item: { moduleId, answers: { [blockId]: AnswerKey }, updatedAt, updatedBy? }
 * One answer per checkpoint for every student; per-student answers can come later.
 *
 * When USE_LOCAL_DB=true, delegates to the JSON-file store in localStore.ts.
 */
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { makeDocClient } from './ddbClient';
import { USE_LOCAL_DB } from '../config/env';
import { localAnswerKeyDb } from './localStore';

export type AnswerKey =
  /** A number the student reads or produces. Within `tolerance` (default 0.01) counts as right. */
  | { type: 'number'; value: number; tolerance?: number }
  /** Text, compared without case or extra spaces; digits-only answers also ignore leading zeros. */
  | { type: 'text'; accept: string[] }
  /** The optionId of the right choice. */
  | { type: 'choice'; optionId: string };

export interface AnswerKeyRecord {
  moduleId:   string;
  answers:    Record<string, AnswerKey>;
  updatedAt?: string;
  updatedBy?: string;
}

const ddb   = makeDocClient();
const TABLE = process.env.DYNAMODB_TABLE_ANSWER_KEYS ?? 'cap-answer-keys';

const ddbAnswerKeyDb = {
  async get(moduleId: string): Promise<AnswerKeyRecord | null> {
    const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { moduleId } }));
    return (r.Item as AnswerKeyRecord | undefined) ?? null;
  },
  async put(rec: AnswerKeyRecord): Promise<void> {
    await ddb.send(new PutCommand({ TableName: TABLE, Item: rec }));
  },
};

export const answerKeyDb = USE_LOCAL_DB ? localAnswerKeyDb : ddbAnswerKeyDb;
