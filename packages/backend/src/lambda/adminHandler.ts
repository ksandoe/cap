/**
 * adminHandler.ts — AWS Lambda entry point for the ADMIN function.
 *
 * Same start-up as handler.ts (secrets first, then the app), but it requires its own secret
 * (ADMIN_JWT_SECRET) and builds the admin app only. See docs/decisions/2026-12-admin-split.md.
 */
import serverless from 'serverless-http';
import { loadSecretsIntoEnv, ADMIN_REQUIRED_SECRET_KEYS } from '../config/secretsManager';
import { makeHandler } from './bootstrap';

export const handler = makeHandler({
  loadSecrets: () => loadSecretsIntoEnv({ required: ADMIN_REQUIRED_SECRET_KEYS }),
  build: async () => {
    const { app } = await import('../adminApp');
    return serverless(app, { binary: ['image/*'] }) as any;
  },
});
