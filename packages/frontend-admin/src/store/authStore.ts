/**
 * authStore.ts — Admin App authentication state (Zustand, in-memory).
 *
 * Holds the signed-in person's token, email and roles. Not persisted: the person signs in again
 * after a refresh (through Cognito, see LoginPage). The roles shown here only decide what the
 * navigation offers; the server reads the person's account on every request and is the only
 * thing that actually enforces them.
 *
 * A person holds one or more of: 'admin' | 'instructor' | 'researcher' | 'author'. No role implies
 * another; 'admin' runs the platform.
 *
 * `displayName` is the email, used for attribution on drafts and validation notes.
 */
import { create } from 'zustand';

export type AdminRole = 'admin' | 'instructor' | 'researcher' | 'author';

interface AuthState {
  token:       string | null;
  email:       string | null;
  roles:       AdminRole[];
  displayName: string | null;
  setAuth:   (token: string, email: string, roles: AdminRole[]) => void;
  clearAuth: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  token:       null,
  email:       null,
  roles:       [],
  displayName: null,
  setAuth:   (token, email, roles) => set({ token, email, roles, displayName: email }),
  clearAuth: () => set({ token: null, email: null, roles: [], displayName: null }),
}));

/** True when the signed-in person holds at least one of the given roles. */
export const holdsAny = (roles: AdminRole[], wanted: AdminRole[]) => wanted.some(r => roles.includes(r));
