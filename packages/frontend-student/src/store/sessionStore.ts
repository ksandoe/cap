/**
 * sessionStore.ts — Zustand in-memory session store.
 *
 * FERPA note: session token and all student-session data are held
 * in memory only (Zustand). Nothing is written to localStorage,
 * sessionStorage, or any browser-persistent storage.
 *
 * If the student refreshes the page, the session token is lost and
 * they must relaunch from Canvas. (Future: encode resume token in URL hash.)
 */
import { create } from 'zustand';
import { Evaluation, CheckinResponse, Recipe, CheckpointState } from '@cap/shared';

export interface ChatTurn { role: string; content: string; hidden?: boolean; grace?: boolean }

interface SessionState {
  token:           string | null;
  sessionId:       string | null;
  moduleId:        string | null;
  currentPhase:    number;
  activityStep:    number;   // index into recipe.steps during phase 2
  attemptNumber:   number;
  recipe:          Recipe | null;
  parameters:      Record<string, string>;  // this student's assigned values
  checkinResponses: CheckinResponse[];
  transcript:      ChatTurn[];
  evaluation:      Evaluation | null;
  instructorPreview: boolean;  // ?instructor=1 — rubric detail shown, clearly labeled
  instructionDone: Record<string, string[]>;  // blockId → ticked instruction/item ids
  persona:         string | null;   // dev launchpad persona — which "Canvas" slot holds our key
  checkpoints:     Record<string, CheckpointState>;  // blockId → right yet, and attempts (never the answer)
  webguiUrl:       string | null;   // the SAP WebGUI to frame (server config); null when not set up

  setSession:      (data: { token: string; sessionId: string; moduleId: string; currentPhase: number; instructorPreview?: boolean; persona?: string }) => void;
  setPhase:        (phase: number) => void;
  setActivityStep: (i: number) => void;
  setRecipe:       (recipe: Recipe) => void;
  setParameters:   (p: Record<string, string>) => void;
  setAttemptNumber:(n: number) => void;
  setCheckinResponses: (responses: CheckinResponse[]) => void;
  setTranscript:   (turns: ChatTurn[]) => void;
  setInstructionDone: (done: Record<string, string[]>) => void;
  setCheckpoints:  (c: Record<string, CheckpointState>) => void;
  setCheckpoint:   (blockId: string, state: CheckpointState) => void;
  setWebguiUrl:    (url: string | null) => void;
  toggleInstructionItem: (blockId: string, itemId: string) => void;
  appendTurn:      (role: string, content: string, hidden?: boolean) => void;
  markLastUserGrace: () => void;   // agent flagged the last user turn as a clarification — doesn't burn budget
  setEvaluation:   (evaluation: Evaluation) => void;
  reset:           () => void;
}

const initial = {
  token:            null,
  sessionId:        null,
  moduleId:         null,
  currentPhase:     1,
  activityStep:     0,
  attemptNumber:    1,
  recipe:           null,
  parameters:       {} as Record<string, string>,
  checkinResponses: [] as CheckinResponse[],
  transcript:       [] as ChatTurn[],
  evaluation:       null,
  instructorPreview: false,
  instructionDone:  {} as Record<string, string[]>,
  persona:          null,
  checkpoints:      {} as Record<string, CheckpointState>,
  webguiUrl:        null as string | null,
};

export const useSessionStore = create<SessionState>((set) => ({
  ...initial,

  setSession:      ({ token, sessionId, moduleId, currentPhase, instructorPreview, persona }) =>
                     set(s => ({ token, sessionId, moduleId, currentPhase,
                           instructorPreview: instructorPreview ?? s.instructorPreview,
                           persona: persona ?? s.persona })),
  setPhase:        (currentPhase) => set({ currentPhase }),
  setActivityStep: (activityStep) => set({ activityStep }),
  setRecipe:       (recipe) => set({ recipe }),
  setParameters:   (parameters) => set({ parameters }),
  setAttemptNumber:(attemptNumber) => set({ attemptNumber }),
  setCheckinResponses: (checkinResponses) => set({ checkinResponses }),
  setTranscript:   (transcript) => set({ transcript }),
  setInstructionDone: (instructionDone) => set({ instructionDone }),
  setCheckpoints:  (checkpoints) => set({ checkpoints }),
  setCheckpoint:   (blockId, state) => set(s => ({ checkpoints: { ...s.checkpoints, [blockId]: state } })),
  setWebguiUrl:    (webguiUrl) => set({ webguiUrl }),
  toggleInstructionItem: (blockId, itemId) => set(s => {
    const cur = new Set(s.instructionDone[blockId] ?? []);
    cur.has(itemId) ? cur.delete(itemId) : cur.add(itemId);
    return { instructionDone: { ...s.instructionDone, [blockId]: [...cur] } };
  }),
  appendTurn:      (role, content, hidden) =>
    set(s => ({ transcript: [...s.transcript, { role, content, hidden }] })),
  markLastUserGrace: () =>
    set(s => {
      const t = [...s.transcript];
      for (let i = t.length - 1; i >= 0; i--) {
        if (t[i].role === 'user' && !t[i].hidden) { t[i] = { ...t[i], grace: true }; break; }
      }
      return { transcript: t };
    }),
  setEvaluation:   (evaluation) => set({ evaluation }),
  reset:           () => set(initial),
}));
