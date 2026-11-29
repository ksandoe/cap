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
    throw new Error(`API error ${resp.status}: ${text}`);
  }
  return resp.json();
}

/** Decode a session JWT's payload (no signature check — the backend verifies it). */
export function decodeSessionToken(token: string): {
  sessionId: string; moduleId: string; currentPhase: number; tempUserId: string;
} {
  return JSON.parse(atob(token.split('.')[1]));
}

export interface CheckinQuestion {
  questionKey:  string;
  questionText: string;
  responseType: 'likert' | 'multiple_choice' | 'short_text';
  theme?:       'past' | 'present' | 'future';
  options?:     string[];
}

export const api = {
  session: {
    get:              (id: string)           => request<any>('GET', `/session/${id}`),
    /** Landing-page status for the token's own session. Always answers normally, even
     *  when the session has ended, so polling it never sends the page anywhere. */
    status:           ()                     => request<{ status: 'not_started' | 'in_progress' | 'saved' | 'ended';
                                                          phaseReached?: number; attemptNumber?: number }>('GET', '/session/status'),
    submitCheckin:    (id: string, responses: any) => request<any>('POST', `/session/${id}/checkin`, { responses }),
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
  /** The lifecycle test activity (server needs TEST_ACTIVITY=on). Acts on the token's own session. */
  testActivity: {
    act: (action: string) => request<{
      ok: true; action: string; score?: number; gradePosted?: boolean; simulated?: boolean;
      durationMs?: number; gradeError?: GradeFailure; canPostAgain?: boolean;
    }>('POST', `/test-activity/${action}`),
  },
  recipe: {
    get:  (moduleId: string)   => request<any>('GET',  `/recipe/${moduleId}`),
    save: (recipe: any)        => request<any>('POST', '/recipe', recipe),
  },
};
