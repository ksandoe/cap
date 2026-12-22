/**
 * InstructorLayout.tsx
 * Routes:
 *   /instructor/modules                  → module list + session dashboard
 *   /instructor/modules/:moduleId        → session list for a module
 *   /instructor/sessions/:sessionId      → transcript + evaluation review
 *   /instructor/validation               → recipe validation log
 *   /instructor/assignments              → which activity each Canvas assignment opens (A7)
 */
import { Routes, Route } from 'react-router-dom';
import { AppShell }           from '../../components/layout/AppShell';
import { ModuleListPage }     from './ModuleListPage';
import { SessionListPage }    from './SessionListPage';
import { TranscriptPage }     from './TranscriptPage';
import { ValidationLogPage }  from './ValidationLogPage';
import { ThresholdsPage }     from './ThresholdsPage';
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
        <Route path="thresholds"                 element={<ThresholdsPage />} />
        <Route path="assignments"                element={<AssignmentsPage />} />
        <Route path="evaluations"                element={<EvaluationsPage />} />
        <Route path="evaluations/:attemptId"     element={<EvaluationDetailPage />} />
        <Route path="*"                          element={<EvaluationsPage />} />
      </Routes>
    </AppShell>
  );
}
