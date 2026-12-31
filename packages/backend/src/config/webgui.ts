/**
 * webgui.ts — the address of the SAP WebGUI that real-SAP activities frame
 * (docs/decisions/2027-01-sap-webgui-activities.md).
 *
 * SAP_WEBGUI_URL is set on the student function in the Lambda console, never in the repository
 * or a recipe. It must be https (http only for localhost, for local development). Unset or not
 * a usable address, the student app shows a notice in place of the frame, and an unusable value
 * is logged once per cold start (without the value).
 */
import { EVENTS } from '@cap/shared';
import { logger } from '../services/eventLogger';

let warned = false;

export function parseWebguiUrl(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) return u.toString();
  } catch { /* fall through */ }
  return null;
}

/** The configured WebGUI address, or null when there is none to frame. */
export function webguiUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const url = parseWebguiUrl(env.SAP_WEBGUI_URL);
  if (!url && env.SAP_WEBGUI_URL?.trim() && !warned) {
    warned = true;
    logger.warn(EVENTS.SAP_WEBGUI_URL_INVALID, { reason: 'SAP_WEBGUI_URL must be an https address' });
  }
  return url;
}
