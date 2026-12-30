/**
 * recordExpiry.test.ts — student records expire on a fixed date (config/retention.ts;
 * Kent, 2026-12-30: 2027-12-31 for the Spring 2027 pilot).
 *
 * Guarantees:
 *   1. RECORD_EXPIRES_ON=YYYY-MM-DD gives the end of that day, UTC, as epoch seconds.
 *   2. Unset, malformed, impossible or past dates fall back to the rolling timer, and a past
 *      date is never returned as a ttl (DynamoDB would delete the record almost at once).
 *   3. Evaluation records (fallback null) get no ttl without a date.
 *   4. A completion record, simulation state and an evaluation record written with the date
 *      set all carry it.
 *
 * Runs against the JSON-file store. No AWS, no Canvas.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { recordExpiry, recordExpiryState } from '../config/retention';

const grade = vi.hoisted(() => ({ post: vi.fn(async (_s: any, _score: number) => {}) }));
vi.mock('../services/grade/gradeService', () => ({ postGradeToCanvas: grade.post }));

process.env.USE_LOCAL_DB       = 'true';
process.env.NODE_ENV           = 'production';
process.env.SESSION_JWT_SECRET = 'record-expiry-test-secret';
process.env.CAP_LOCAL_DB_FILE  = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'cap-expiry-test-')), 'db.json');
process.env.CANVAS_MODE        = 'live';

const NOW = Date.UTC(2027, 0, 25, 12, 0, 0);           // first day of the pilot
const END_2027 = Date.UTC(2027, 11, 31, 23, 59, 59) / 1000;
const DAY = 24 * 3600;

describe('recordExpiry', () => {
  it('uses the end of the configured day, UTC', () => {
    const env = { RECORD_EXPIRES_ON: '2027-12-31' };
    expect(recordExpiry(120, env, NOW)).toBe(END_2027);
    expect(recordExpiry(null, env, NOW)).toBe(END_2027);
    expect(recordExpiryState(env, NOW)).toEqual({ state: 'set', epoch: END_2027, date: '2027-12-31' });
  });

  it('falls back to the rolling timer when unset', () => {
    expect(recordExpiryState({}, NOW).state).toBe('unset');
    expect(recordExpiry(120, {}, NOW)).toBe(NOW / 1000 + 120 * DAY);
    expect(recordExpiry(null, {}, NOW)).toBeUndefined();
  });

  it.each(['31/12/2027', '2027-12-31T00:00', '2027-02-30', '2027-13-01', 'soon'])(
    'treats %s as invalid and falls back', raw => {
      const env = { RECORD_EXPIRES_ON: raw };
      expect(recordExpiryState(env, NOW).state).toBe('invalid');
      expect(recordExpiry(120, env, NOW)).toBe(NOW / 1000 + 120 * DAY);
      expect(recordExpiry(null, env, NOW)).toBeUndefined();
    });

  it('never returns a past date: it falls back instead', () => {
    const env = { RECORD_EXPIRES_ON: '2026-12-31' };
    expect(recordExpiryState(env, NOW)).toEqual({ state: 'past', date: '2026-12-31' });
    const ttl = recordExpiry(120, env, NOW)!;
    expect(ttl).toBe(NOW / 1000 + 120 * DAY);
    expect(ttl).toBeGreaterThan(NOW / 1000);
    expect(recordExpiry(null, env, NOW)).toBeUndefined();
  });

  it('still applies on the day itself, and not the moment after', () => {
    const env = { RECORD_EXPIRES_ON: '2027-12-31' };
    expect(recordExpiryState(env, Date.UTC(2027, 11, 31, 23, 0, 0)).state).toBe('set');
    expect(recordExpiryState(env, Date.UTC(2027, 11, 31, 23, 59, 59)).state).toBe('past');
  });
});

describe('student records carry the fixed date', () => {
  // A date far enough ahead that the real clock is always before it.
  const FAR = '2099-12-31';
  const FAR_EPOCH = Date.UTC(2099, 11, 31, 23, 59, 59) / 1000;
  let api: any;

  beforeAll(async () => {
    process.env.RECORD_EXPIRES_ON = FAR;
    const { seedLocalStore } = await import('../db/localStore');
    seedLocalStore();
    api = {
      orchestrator: await import('../services/orchestrator/orchestratorService'),
      sessionDb:    (await import('../db/sessionDb')).sessionDb,
      completionDb: (await import('../db/completionDb')).completionDb,
    };
  });
  afterAll(() => { delete process.env.RECORD_EXPIRES_ON; });

  it('on the completion record, at launch and at completion', async () => {
    const { sessionToken } = await api.orchestrator.createSession({
      canvasUuid: 'exp-1', ltiContextId: 'ctx-1', ltiResourceLinkId: 'link-1',
      agsEndpoint: 'https://canvas.example.test/lineitem/1', lisResultSourcedId: 'lis-1',
      ltiSub: 'sub-1', moduleId: 'sim-sales-process', returnUrl: 'https://canvas.example.test/return',
    });
    expect((await api.completionDb.get('exp-1', 'sim-sales-process')).ttl).toBe(FAR_EPOCH);

    const sessionId = JSON.parse(Buffer.from(sessionToken.split('.')[1], 'base64url').toString()).sessionId;
    await api.orchestrator.finishSession(await api.sessionDb.getSession(sessionId), true);
    const rec = await api.completionDb.get('exp-1', 'sim-sales-process');
    expect(rec.status).toBe('completed');
    expect(rec.ttl).toBe(FAR_EPOCH);
  });

  it('on the evaluation record', async () => {
    const { sessionToken } = await api.orchestrator.createSession({
      canvasUuid: 'exp-3', ltiContextId: 'ctx-1', ltiResourceLinkId: 'link-1',
      moduleId: 'sim-sales-process',
    });
    const id = JSON.parse(Buffer.from(sessionToken.split('.')[1], 'base64url').toString()).sessionId;
    const res: any = { status: vi.fn(() => res), json: vi.fn(() => res) };
    await api.orchestrator.completeSession(
      { params: { id }, body: { evaluation: { overallScore: 90, dimensionRatings: [] }, transcript: [] } } as any, res);
    expect(res.json).toHaveBeenCalledWith({ ok: true });
    const { localEvalDb } = await import('../db/localStore');
    expect(((await localEvalDb.getAttempt(id)) as any).ttl).toBe(FAR_EPOCH);
  });

  it('on simulation state', async () => {
    const { localSimDb } = await import('../db/localStore');
    const { attrs } = await localSimDb.nextSeq('exp-2', 'TEST#SEQ');
    expect(attrs.ttl).toBe(FAR_EPOCH);
  });
});
