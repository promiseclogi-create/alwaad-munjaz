import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { useModules } from '../lib/queries';
import { Badge, PageHeader } from '../components/ui';
import PermissionSummary from '../components/PermissionSummary';
import type { PermissionAction } from '../lib/types';

export default function MyProfile() {
  const { t } = useTranslation();
  const { profile, permissions } = useAuth();
  const modules = useModules();
  if (!profile) return null;
  const perms = [...permissions].map((p) => { const [module_key, action] = p.split(':'); return { module_key, action: action as PermissionAction }; });
  const rows: [string, string | null][] = [
    [t('users.name'), profile.full_name], [t('users.username'), profile.username], [t('users.accountId'), profile.account_code],
    [t('users.email'), profile.email], [t('users.phone'), profile.phone], [t('users.department'), profile.department],
  ];
  return (
    <>
      <PageHeader title={t('profile.title')} />
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card p-5">
          <div className="flex gap-2 mb-4">
            <Badge tone="brand">{t(`users.types.${profile.account_type}`)}</Badge>
            {profile.is_super_admin && <Badge tone="warning">{t('users.superAdmin')}</Badge>}
          </div>
          <dl className="divide-y divide-line">
            {rows.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 py-2.5 text-sm"><dt className="text-ink-2">{k}</dt><dd className="font-medium" dir="auto">{v || '—'}</dd></div>
            ))}
          </dl>
        </div>
        <div className="card p-5">
          <h2 className="font-semibold mb-3">{t('dashboard.yourAccess')}</h2>
          <PermissionSummary modules={modules.data ?? []} perms={perms} />
        </div>
      </div>
    </>
  );
}
