/**
 * api.ts — Typed API client for the backend.
 * Automatically attaches the session token from the Zustand store.
 */
import { useSessionStore } from '../store/sessionStore';
import type { GradeFailure } from '@cap/shared';

// Dev: '/api' is proxied to localhost:3001 by Vite.
// Deployed: the Lambda serves the SPA and the API from the same origin,
// so same-origin ('') is correct. VITE_API_URL overrides either way.
export const API_BASE = (import.meta as any).env?.VITE_API_URL
  ?? (typeof window !== 'undefined' && /^(localhost|127\.)/.test(window.location.hostname) ? '/api' : '');
const BASE = API_BASE;

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = useSessionStore.getState().token;
  const resp  = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type':  'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!resp.ok) {
    const text = await resp.text();
    // A session record can vanish (redeploy, instance recycle, expiry) while the JWT
    // is still valid. Go to the exit page, which tells the student to reopen the
    // activity from Canvas, rather than dead-ending on an error inside a phase. A
    // session started from the developer launchpad also gets a link back to it.
    if (text.includes('SESSION_NOT_FOUND')) {
      const dev = useSessionStore.getState().persona ? '&dev=1' : '';
      window.location.assign(`/exit?reason=expired${dev}`);
      return new Promise<T>(() => {}); // navigation in progress
    }
    let code: string | undefined;
    try { code = JSON.parse(text)?.error?.code; } catch { /* not JSON */ }
    throw new ApiError(resp.status, code, `API error ${resp.status}: ${text}`);
  }
  return resp.json();
}

/** Decode a session JWT's payload (no signature check — the backend verifies it). */
export function decodeSessionToken(token: string): {
  sessionId: string; moduleId: string; currentPhase: number; tempUserId: string;
} {
  return JSON.parse(atob(token.split('.')[1]));
}

/** What GET /session/status answers (the landing page and the launch page read it). */
export interface LandingStatus {
  status: 'not_started' | 'in_progress' | 'saved' | 'ended' | 'completed';
  kind?: 'activity' | 'survey' | 'test';
  phaseReached?: number; attemptNumber?: number;
  /** Completed only: whether the grade has reached Canvas. */
  grade?: 'posted' | 'pending' | 'none';
  /** Completed only: whether the button may open the activity again. */
  canOpen?: boolean;
  /** Launched in a test course (docs/decisions/2026-12-test-mode.md): show the test banner. */
  testMode?: boolean;
}

/** Thrown for a 4xx/5xx; `code` is the server's error code when it sent one. */
export class ApiError extends Error {
  constructor(public status: number, public code: string | undefined, message: string) { super(message); }
}

export interface CheckinQuestion {
  questionKey:  string;
  questionText: string;
  responseType: 'likert' | 'multiple_choice' | 'short_text';
  theme?:       'past' | 'present' | 'future';
  options?:     string[];
}

export const api = {
  launchCode: {
    /** Exchange a launch address's one-time code for the session token (A3). Needs no token. */
    exchange: (code: string) => request<{ sessionToken: string }>('POST', '/launch-code/exchange', { code }),
  },
  survey: {
    /** Issue a survey ticket; answers the survey address to go to (WP7 S3). */
    start: () => request<{ redirect: string }>('POST', '/survey/start'),
  },
  session: {
    get:              (id: string)           => request<any>('GET', `/session/${id}`),
    /** Landing-page status for the token's own session. Always answers normally, even
     *  when the session has ended, so polling it never sends the page anywhere. */
    status:           ()                     => request<LandingStatus>('GET', '/session/status'),
    /** Test courses only: remove this learner's sessions, completion and simulator documents. */
    startOver:        ()                     => request<{ ok: true }>('POST', '/session/start-over'),
    /** A one-time code that signs a new tab in to this session (A3). */
    launchCode:       ()                     => request<{ code: string }>('POST', '/session/launch-code'),
    submitCheckin:    (id: string, responses: any) => request<any>('POST', `/session/${id}/checkin`, { responses }),
    /** Answer a checkpoint question (real-SAP activities). Says whether it is right, never the answer. */
    checkpoint:       (id: string, blockId: string, answer: string) =>
                        request<{ correct: boolean; attempts: number }>('POST', `/session/${id}/checkpoint`, { blockId, answer }),
    verifySap:        (id: string)           => request<any>('POST', `/session/${id}/verify-sap`),
    verifyStatus:     (id: string)           => request<any>('GET',  `/session/${id}/verify-status`),
    complete:         (id: string, evaluation: any, transcript?: any[]) =>
                        request<any>('POST', `/session/${id}/complete`, { evaluation, transcript }),
    progress:         (id: string, p: { activityStep?: number; instructionDone?: Record<string, string[]> }) =>
                        request<any>('POST', `/session/${id}/progress`, p),
    save:             (id: string)           => request<{ ok: boolean; resumeWithinDays: number }>('POST', `/session/${id}/save`),
    retry:            (id: string, toPhase?: number) => request<any>('POST', `/session/${id}/retry`, toPhase ? { toPhase } : {}),
  },
  assessment: {
    checkinQuestions: ()                     => request<{ questions: CheckinQuestion[] }>('POST', '/assessment/checkin-questions', {}),
    turn:             (messages: any[])      => request<{ response: string }>('POST', '/assessment/turn', { messages }),
    evaluate:         (transcript: any[])    => request<{ evaluation: any }>('POST', '/assessment/evaluate', { transcript }),
  },
  /** The lifecycle test activity (test courses only). Acts on the token's own session. */
  testActivity: {
    act: (action: string) => request<{
      ok: true; action: string; score?: number; gradePosted?: boolean; simulated?: boolean;
      durationMs?: number; gradeError?: GradeFailure; canPostAgain?: boolean;
    }>('POST', `/test-activity/${action}`),
  },
  recipe: {
    get:  (moduleId: string)   => request<any>('GET',  `/recipe/${moduleId}`),
  },
};
