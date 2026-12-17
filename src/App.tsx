import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './lib/auth';
import AppShell from './layout/AppShell';
import { PLANNED_ROUTES } from './layout/nav';
import Login from './pages/Login';
import ChangePassword from './pages/ChangePassword';
import LoadingScreen from './pages/LoadingScreen';
import Dashboard from './pages/Dashboard';
import MyProfile from './pages/MyProfile';
import { Forbidden, NotFound, Planned } from './pages/Status';
import Users from './pages/admin/Users';
import Roles from './pages/admin/Roles';
import AuditLogs from './pages/admin/AuditLogs';

/** UI guard only. The database enforces the same rule through RLS. */
function RequirePermission({ module, children }: { module: string; children: ReactNode }) {
  const { can } = useAuth();
  return can(module, 'view') ? <>{children}</> : <Forbidden />;
}

export default function App() {
  const { loading, session, profile } = useAuth();
  if (loading) return <LoadingScreen />;
  if (!session || !profile || profile.status !== 'active') {
    return (
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }
  if (profile.must_reset_password) return <ChangePassword />;

  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route element={<AppShell />}>
        <Route index element={<RequirePermission module="dashboard"><Dashboard /></RequirePermission>} />
        <Route path="me" element={<MyProfile />} />
        <Route path="admin/users" element={<RequirePermission module="users"><Users /></RequirePermission>} />
        <Route path="admin/roles" element={<RequirePermission module="roles"><Roles /></RequirePermission>} />
        <Route path="admin/audit" element={<RequirePermission module="audit_logs"><AuditLogs /></RequirePermission>} />
        {PLANNED_ROUTES.map((r) => (
          <Route key={r.path} path={r.path.slice(1)} element={<RequirePermission module={r.module}><Planned /></RequirePermission>} />
        ))}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
