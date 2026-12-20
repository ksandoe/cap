/**
 * RequireAuth.tsx — Role-based route guard.
 * Sends a person who is not signed in to /login, and one who holds none of the
 * listed roles back to the home page (which shows only what they may open).
 */
import { Navigate, Outlet } from 'react-router-dom';
import { useAuthStore, AdminRole, holdsAny } from '../../store/authStore';

interface Props { roles: AdminRole[]; }

export function RequireAuth({ roles }: Props) {
  const { token, roles: mine } = useAuthStore();
  if (!token || mine.length === 0)   return <Navigate to="/login" replace />;
  if (!holdsAny(mine, roles))        return <Navigate to="/" replace />;
  return <Outlet />;
}
