/**
 * api.ts — Typed API client for the Admin App.
 * Shares the same backend as the Student App.
 * Attaches the admin JWT from the auth store.
 */
import { useAuthStore } from '../store/authStore';

// Dev: '/api' is proxied to localhost:3001 by Vite.
// Deployed: the Lambda serves the SPA and the API from the same origin,
// so same-origin ('') is correct. VITE_API_URL overrides either way.
export const API_BASE = (import.meta as any).env?.VITE_API_URL
  ?? (typeof window !== 'undefined' && /^(localhost|127\.)/.test(window.location.hostname) ? '/api' : '');
const BASE = API_BASE;

export interface AccountRow {
  email: string; roles: string[]; active: boolean;
  createdAt: string; createdBy: string; updatedAt?: string; updatedBy?: string; lastSignInAt?: string;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = useAuthStore.getState().token;
  let resp: Response;
  try {
    resp = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error('Backend unreachable — is the API server running on :3001?');
  }
  if (!resp.ok) {
    const text = await resp.text();
    // The Vite dev proxy returns an HTML 500 when the backend is down —
    // surface that case plainly instead of dumping markup into the UI.
    if (text.trimStart().startsWith('<')) {
      throw new Error(`API ${resp.status} — backend may be down or restarting on :3001`);
    }
    throw new Error(`API ${resp.status}: ${text}`);
  }
  return resp.json();
}

export const adminApi = {
  // v3 guided authoring — drafts + AI generation dialog
  authoring: {
    listDrafts:  ()                 => request<{ drafts: any[] }>('GET',  '/admin/authoring/drafts'),
    createDraft: (body: any)        => request<{ draft: any }>('POST',    '/admin/authoring/drafts', body),
    getDraft:    (id: string)       => request<{ draft: any }>('GET',     `/admin/authoring/drafts/${encodeURIComponent(id)}`),
    updateDraft: (id: string, body: any) => request<{ draft: any }>('PUT',`/admin/authoring/drafts/${encodeURIComponent(id)}`, body),
    deleteDraft: (id: string)       => request<{ ok: boolean }>('DELETE', `/admin/authoring/drafts/${encodeURIComponent(id)}`),
    publish:     (id: string)       => request<{ recipe: any }>('POST',   `/admin/authoring/drafts/${encodeURIComponent(id)}/publish`),
    extractText: (file: { filename: string; data: string }) =>
                                    request<{ filename: string; text: string; chars: number }>('POST', '/admin/authoring/extract-text', file),
    generate:    (body: any)        => request<{ generated: any; draft?: any }>('POST', '/admin/authoring/generate', body),
  },
  recipe: {
    list:          ()                 => request<{ recipes: any[] }>('GET', '/admin/recipe'),
    get:           (moduleId: string) => request<any>('GET',  `/admin/recipe/${moduleId}`),
    listVersions:  (moduleId: string) => request<any>('GET',  `/admin/recipe/${moduleId}/list`),
    save:          (recipe: any)      => request<any>('POST', '/admin/recipe', recipe),
    previewCheckin:(moduleId: string, recipe?: any) => request<{ questions: any[] }>('POST', `/admin/recipe/${moduleId}/preview-checkin`, recipe ? { recipe } : {}),
  },
  sessions: {
    list:        (moduleId: string)   => request<any>('GET',  `/admin/sessions?moduleId=${moduleId}`),
    getTranscript:(id: string)        => request<any>('GET',  `/admin/sessions/${id}/transcript`),
    exportCsv:   (moduleId: string)   => request<any>('GET',  `/admin/sessions/export?moduleId=${moduleId}`),
    grantRetry:  (id: string, reason: string) => request<any>('POST', `/admin/sessions/${id}/grant-retry`, { reason }),
    reviewEval:  (id: string, ratings: any)   => request<any>('POST', `/admin/sessions/${id}/review`, { ratings }),
  },
  evaluations: {
    list: (moduleId: string) => request<any>('GET',  `/admin/evaluations?moduleId=${moduleId}`),
    get:  (id: string)       => request<any>('GET',  `/admin/evaluations/${id}`),
  },
  research: {
    query:       (params: any)        => request<any>('POST', '/admin/research/query', params),
    export:      (params: any)        => request<any>('POST', '/admin/research/export', params),
    consentConfig:(moduleId: string)  => request<any>('GET',  `/admin/research/consent?moduleId=${moduleId}`),
  },
  admin: {
    uploadImage: (img: { data: string; contentType: string; moduleId?: string }) =>
                        request<{ url: string; bytes: number }>('POST', '/admin/images', img),
    moduleConfig: {
      get:  (moduleId: string)        => request<any>('GET',  `/admin/module-config/${moduleId}`),
      save: (config: any)             => request<any>('POST', '/admin/module-config', config),
    },
    bindings: {
      list:   ()                      => request<{ bindings: any[]; activities: { moduleId: string; moduleTitle: string }[];
                                                   serverMode: 'test' | 'production';
                                                   testCourses: { platformKey: string; contextPart: string; setAt: string | null; setBy: string | null }[] }>('GET', '/admin/bindings'),
      bind:   (b: { platformKey: string; linkKey: string; activityId: string; confirm?: boolean }) => request<any>('POST', '/admin/bindings', b),
      unbind: (b: { platformKey: string; linkKey: string }) => request<any>('POST', '/admin/bindings/unbind', b),
      testCourse: (b: { platformKey: string; contextPart: string; on: boolean }) => request<any>('POST', '/admin/test-courses', b),
    },
    activities: {
      list:   () => request<ActivityList>('GET', '/admin/activities'),
      get:    (id: string) => request<{ activity: ActivityDetail }>('GET', `/admin/activities/${encodeURIComponent(id)}`),
      create: (a: ActivityInput) => request<{ activityId: string }>('POST', '/admin/activities', a),
      update: (id: string, a: Partial<ActivityInput>) => request<{ ok: true; changed: string[] }>('PUT', `/admin/activities/${encodeURIComponent(id)}`, a),
      retire: (id: string, retired: boolean) => request<{ ok: true }>('POST', `/admin/activities/${encodeURIComponent(id)}/retire`, { retired }),
      adopt:  (id: string) => request<{ activityId: string }>('POST', `/admin/activities/${encodeURIComponent(id)}/adopt`, {}),
    },
    sapPool: {
      status:  ()                     => request<any>('GET',  '/admin/sap-pool/status'),
      import:  (accounts: any[])      => request<any>('POST', '/admin/sap-pool/import', { accounts }),
      release: (username: string)     => request<any>('POST', `/admin/sap-pool/${username}/release`),
    },
    auditLog: {
      query: (params: any)            => request<any>('POST', '/admin/audit-log/query', params),
    },
    health:    ()                     => request<any>('GET',  '/admin/health'),
    accounts: {
      list:   ()                                            => request<{ accounts: AccountRow[] }>('GET', '/admin/accounts'),
      create: (email: string, roles: string[])              => request<{ account: AccountRow }>('POST', '/admin/accounts', { email, roles }),
      update: (email: string, patch: { roles?: string[]; active?: boolean }) =>
                request<{ account: AccountRow }>('PUT', `/admin/accounts/${encodeURIComponent(email)}`, patch),
    },
    platform: {
      get:          ()                => request<any>('GET',    '/admin/platform'),
      saveRubric:   (rubric: any[])   => request<any>('PUT',    '/admin/platform/rubric', { rubric }),
      resetRubric:  ()                => request<any>('DELETE', '/admin/platform/rubric'),
    },
    irbConfig: {
      get:  (moduleId: string)        => request<any>('GET',  `/admin/irb-config/${moduleId}`),
      save: (config: any)             => request<any>('POST', '/admin/irb-config', config),
    },
  },
};

/** Activities (WP8 part B): what a Canvas assignment opens. */
export type ActivityStatus = 'ready' | 'retired' | 'module_missing' | 'module_incomplete' | 'sim_unconfigured' | 'survey_unconfigured' | 'answers_missing';
export interface ActivityRow {
  activityId: string; source: 'module' | 'survey'; title: string; description: string;
  recipeModuleId?: string; moduleTitle?: string; moduleVersion?: number;
  activityKind: 'sim' | 'live' | 'survey'; surveyHost?: string;
  overallMin: number; dimensionFloor: number; retired: boolean; status: ActivityStatus;
  createdAt?: string; createdBy?: string; assignments: number; locked: boolean;
}
export interface ActivityList {
  activities: ActivityRow[];
  legacy: { moduleId: string; moduleTitle: string; activityKind: 'sim' | 'live' | 'survey'; assignments: number }[];
  modules: { moduleId: string; moduleTitle: string; moduleDescription: string; version: number; complete: boolean; simAvailable: boolean }[];
  hosts: string[];
  defaults: { overallMin: number; dimensionFloor: number };
}
export interface ActivityDetail {
  activityId: string; source: 'module' | 'survey'; title: string; description: string;
  recipeModuleId: string | null; activityKind: 'sim' | 'live' | 'survey' | null; surveyAddress: string;
  overallMin: number; dimensionFloor: number; retired: boolean;
}
export interface ActivityInput {
  source: 'module' | 'survey'; title: string; description: string;
  recipeModuleId?: string; activityKind?: 'sim' | 'live'; surveyAddress?: string;
  overallMin?: number; dimensionFloor?: number;
}
