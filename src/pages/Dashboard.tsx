import { useTranslation } from 'react-i18next';
import { Info, ShieldCheck, UserCheck, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { useAuth } from '../lib/auth';
import { useModules, useProfiles, useRoles } from '../lib/queries';
import { Alert, PageHeader } from '../components/ui';
import PermissionSummary from '../components/PermissionSummary';
import type { PermissionAction } from '../lib/types';

function Kpi({ icon, label, value }: { icon: ReactNode; label: string; value: number | string }) {
  return (
    <div className="card p-5 flex items-center gap-4">
      <div className="size-11 rounded-lg bg-brand-50 text-brand-600 flex items-center justify-center">{icon}</div>
      <div>
        <div className="text-sm text-ink-2">{label}</div>
        <div className="text-2xl font-semibold tabular-nums">{value}</div>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const { t } = useTranslation();
  const { profile, can, permissions } = useAuth();
  const canUsers = can('users');
  const profiles = useProfiles();
  const roles = useRoles();
  const modules = useModules();
  const perms = [...permissions].map((p) => { const [module_key, action] = p.split(':'); return { module_key, action: action as PermissionAction }; });

  return (
    <>
      <PageHeader title={t('dashboard.title')} subtitle={t('dashboard.hello', { name: profile?.full_name || profile?.username || '' })} />
      <div className="mb-6"><Alert tone="info"><span className="inline-flex gap-2"><Info className="size-4 shrink-0 mt-0.5" />{t('dashboard.phaseNote')}</span></Alert></div>
      {canUsers && (
        <div className="grid gap-4 sm:grid-cols-3 mb-6">
          <Kpi icon={<Users className="size-5" />} label={t('dashboard.usersTotal')} value={profiles.data?.length ?? '—'} />
          <Kpi icon={<UserCheck className="size-5" />} label={t('dashboard.usersActive')} value={profiles.data?.filter((p) => p.status === 'active').length ?? '—'} />
          <Kpi icon={<ShieldCheck className="size-5" />} label={t('dashboard.rolesTotal')} value={roles.data?.length ?? '—'} />
        </div>
      )}
      <div className="card p-5 max-w-2xl">
        <h2 className="font-semibold mb-3">{t('dashboard.yourAccess')}</h2>
        <PermissionSummary modules={modules.data ?? []} perms={perms} />
      </div>
    </>
  );
}
