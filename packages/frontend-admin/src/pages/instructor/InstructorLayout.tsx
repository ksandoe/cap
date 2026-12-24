/**
 * InstructorLayout.tsx
 * Routes:
 *   /instructor/modules                  → module list + session dashboard
 *   /instructor/modules/:moduleId        → session list for a module
 *   /instructor/sessions/:sessionId      → transcript + evaluation review
 *   /instructor/validation               → recipe validation log
 *   /instructor/assignments              → which activity each Canvas assignment opens (A7)
 *   /instructor/activities               → the activities instructors create (WP8 part B); the old
 *                                          /instructor/thresholds and /author/surveys lead here
 */
import { Routes, Route, Navigate } from 'react-router-dom';
import { AppShell }           from '../../components/layout/AppShell';
import { ModuleListPage }     from './ModuleListPage';
import { SessionListPage }    from './SessionListPage';
import { TranscriptPage }     from './TranscriptPage';
import { ValidationLogPage }  from './ValidationLogPage';
import { ActivitiesPage }     from './ActivitiesPage';
import { AssignmentsPage }    from './AssignmentsPage';
import { EvaluationsPage, EvaluationDetailPage } from './EvaluationsPage';

export function InstructorLayout() {
  return (
    <AppShell>
      <Routes>
        <Route path="modules"                    element={<ModuleListPage />} />
        <Route path="modules/:moduleId"          element={<SessionListPage />} />
        <Route path="sessions/:sessionId"        element={<TranscriptPage />} />
        <Route path="validation"                 element={<ValidationLogPage />} />
        <Route path="activities"                 element={<ActivitiesPage />} />
        <Route path="thresholds"                 element={<Navigate to="/instructor/activities" replace />} />
        <Route path="assignments"                element={<AssignmentsPage />} />
        <Route path="evaluations"                element={<EvaluationsPage />} />
        <Route path="evaluations/:attemptId"     element={<EvaluationDetailPage />} />
        <Route path="*"                          element={<EvaluationsPage />} />
      </Routes>
    </AppShell>
  );
}
