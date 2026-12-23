/**
 * testMode.ts — is this launch in a test course, and may this person map an assignment?
 * (docs/decisions/2026-12-test-mode.md)
 *
 * A course is a TEST COURSE when the server runs with CAP_MODE=test, or when an admin has
 * marked that course in the admin app. Everywhere else production rules apply. A failed read
 * of the mark counts as production: the stricter rules.
 */
import { serverMode } from '../../config/capMode';
import { bindingDb } from '../../db/bindingDb';
import { logger } from '../eventLogger';
import { EVENTS } from '@cap/shared';

export const ROLES_CLAIM = 'https://purl.imsglobal.org/spec/lti/claim/roles';

const LIS = 'http://purl.imsglobal.org/vocab/lis/v2/';
/** Canvas roles that may choose an unmapped assignment's activity in production. Full URIs only. */
const STAFF_ROLES: ReadonlySet<string> = new Set([
  `${LIS}membership#Instructor`,
  `${LIS}membership#ContentDeveloper`,
  `${LIS}membership#Administrator`,
  `${LIS}institution/person#Administrator`,
  `${LIS}system/person#Administrator`,
  `${LIS}system/person#SysAdmin`,
]);
/** Sub-roles of Instructor, for example membership/Instructor#TeachingAssistant. */
const INSTRUCTOR_SUBROLE = `${LIS}membership/Instructor#`;

/** True when the verified launch names a teaching or administrative role. Never logs the roles. */
export function isStaffLaunch(claims: Record<string, any>): boolean {
  const roles = claims[ROLES_CLAIM];
  if (!Array.isArray(roles)) return false;
  return roles.some(r => typeof r === 'string' && (STAFF_ROLES.has(r) || r.startsWith(INSTRUCTOR_SUBROLE)));
}

export async function isTestCourse(platformKey: string, contextPart: string): Promise<boolean> {
  if (serverMode() === 'test') return true;
  try {
    return !!(await bindingDb.getTestCourse(platformKey, contextPart));
  } catch (err) {
    logger.warn(EVENTS.TEST_COURSE_READ_FAILED, { error: (err as any)?.name ?? 'Error' });
    return false;
  }
}
