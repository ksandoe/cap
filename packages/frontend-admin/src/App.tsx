/**
 * App.tsx — Admin App top-level routing
 *
 * The Admin App is a role-gated, directly-accessed application.
 * It is NOT launched via LTI. A person signs in through
 * Amazon Cognito; their account holds one or more roles.
 *
 * Route structure:
 *   /login                    — Sign in (Cognito, or the seeded people locally)
 *   /auth/callback            — where Cognito sends the person back
 *   /author/*                 — Domain expert: recipe authoring
 *   /instructor/*             — Instructor: module dashboards, transcripts
 *   /researcher/*             — Researcher: de-identified data browser
 *   /admin/*                  — Administrator: pool, config, audit log
 *
 * All routes except /login require authentication.
 * Each section is open only to people who hold its role; anyone else is
 * sent back to the home page, which lists what they may open.
 */
import { Routes, Route, Navigate } from 'react-router-dom';
import { LoginPage }        from './pages/LoginPage';
import { AuthCallbackPage } from './pages/AuthCallbackPage';
import { DashboardPage }    from './pages/DashboardPage';
import { AuthorLayout }     from './pages/author/AuthorLayout';
import { InstructorLayout } from './pages/instructor/InstructorLayout';
import { ResearcherLayout } from './pages/researcher/ResearcherLayout';
import { AdminLayout }      from './pages/admin/AdminLayout';
import { RequireAuth }      from './components/layout/RequireAuth';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/auth/callback" element={<AuthCallbackPage />} />

      <Route element={<RequireAuth roles={['author']} />}>
        <Route path="/author/*"     element={<AuthorLayout />} />
      </Route>
      <Route element={<RequireAuth roles={['instructor']} />}>
        <Route path="/instructor/*" element={<InstructorLayout />} />
      </Route>
      <Route element={<RequireAuth roles={['researcher']} />}>
        <Route path="/researcher/*" element={<ResearcherLayout />} />
      </Route>
      <Route element={<RequireAuth roles={['admin']} />}>
        <Route path="/admin/*"      element={<AdminLayout />} />
      </Route>
      <Route element={<RequireAuth roles={['admin', 'instructor', 'researcher', 'author']} />}>
        <Route path="/"             element={<DashboardPage />} />
      </Route>

      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
