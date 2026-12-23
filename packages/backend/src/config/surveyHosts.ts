/**
 * surveyHosts.ts — where a survey activity may send a student (work package 7, S2).
 *
 * SURVEY_HOST_ALLOWLIST: comma-separated host names (Chico State's Qualtrics host), set on both
 * functions: the admin app checks an address when it is saved, the student function checks it
 * again before every redirect. Empty or unset allows nothing.
 */
export function surveyHosts(): string[] {
  return (process.env.SURVEY_HOST_ALLOWLIST ?? '')
    .split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
}

/** Why this address may not be used as a survey address, or null when it may. */
export function surveyAddressProblem(address: unknown): string | null {
  if (typeof address !== 'string' || !address.trim()) return 'Enter the survey address.';
  if (address.length > 2000) return 'The survey address is too long.';
  let url: URL;
  try { url = new URL(address.trim()); } catch { return 'The survey address is not a valid web address.'; }
  if (url.protocol !== 'https:') return 'The survey address must start with https://.';
  if (url.username || url.password) return 'The survey address must not contain a user name or password.';
  const hosts = surveyHosts();
  if (!hosts.length) return 'No survey host is allowed yet: SURVEY_HOST_ALLOWLIST is not set on this server.';
  if (!hosts.includes(url.hostname.toLowerCase()))
    return `The survey address must be on an allowed host (${hosts.join(', ')}).`;
  if (url.searchParams.has('ct')) return 'The survey address must not already contain a ct parameter.';
  return null;
}
