/**
 * sections.ts — Single source of truth for admin-app sections + their links.
 *
 * Used by the dashboard tiles and the top-nav dropdowns so the two never
 * drift apart. `soon` marks links whose pages exist only as honest stubs
 * (PlannedPage / preview mocks) — shown tagged "not yet built" in both places.
 */
import type { AdminRole } from '../store/authStore';

export interface SectionLink { label: string; to: string; soon?: boolean }
export interface Section {
  title: string;
  /** The role that opens this section. A person sees the sections of the roles they hold. */
  role: AdminRole;
  blurb: string;
  links: SectionLink[];
}

export const SECTIONS: Section[] = [
  {
    title: 'Authoring',
    role: 'author',
    blurb: 'Guided module authoring — draft modules with AI assistance across multiple sessions, then publish.',
    links: [
      { label: 'Modules',                  to: '/author/recipes'  },
      { label: 'New module — AI-assisted', to: '/author/generate' },
      { label: 'Surveys',                  to: '/author/surveys'  },
    ],
  },
  {
    title: 'Instructor',
    role: 'instructor',
    blurb: 'Monitor module activity, review session transcripts and evaluations, manage retries.',
    links: [
      { label: 'Canvas assignments', to: '/instructor/assignments' },
      { label: 'Passing thresholds', to: '/instructor/thresholds' },
      { label: 'Evaluation records', to: '/instructor/evaluations' },
      { label: 'Modules',            to: '/instructor/modules',    soon: true },
      { label: 'Validation log',     to: '/instructor/validation', soon: true },
    ],
  },
  {
    title: 'Researcher',
    role: 'researcher',
    blurb: 'De-identified session data for approved research. Consent and IRB-gated exports.',
    links: [
      { label: 'Data browser',  to: '/researcher/data',    soon: true },
      { label: 'Export',        to: '/researcher/export',  soon: true },
      { label: 'Consent',       to: '/researcher/consent', soon: true },
      { label: 'IRB approval',  to: '/researcher/irb',     soon: true },
    ],
  },
  {
    title: 'Administration',
    role: 'admin',
    blurb: 'Accounts and roles, platform settings, SAP account pool, integration health, and audit log.',
    links: [
      { label: 'Accounts & roles',                     to: '/admin/accounts' },
      { label: 'Platform settings — master rubric',    to: '/admin/platform' },
      { label: 'Health',        to: '/admin/health' },
      { label: 'Module config', to: '/admin/modules',   soon: true },
      { label: 'SAP pool',      to: '/admin/sap-pool',  soon: true },
      { label: 'Audit log',     to: '/admin/audit-log', soon: true },
    ],
  },
];
