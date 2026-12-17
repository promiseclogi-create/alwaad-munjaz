import { useTranslation } from 'react-i18next';
import { localized } from '../i18n';
import type { ModuleDef, PermissionAction } from '../lib/types';
import { Badge } from './ui';

/** Read-only list of modules a user can access and the actions per module. */
export default function PermissionSummary({ modules, perms }: { modules: ModuleDef[]; perms: { module_key: string; action: PermissionAction }[] }) {
  const { t, i18n } = useTranslation();
  const byModule = new Map<string, PermissionAction[]>();
  perms.forEach((p) => byModule.set(p.module_key, [...(byModule.get(p.module_key) ?? []), p.action]));
  const rows = modules.filter((m) => byModule.has(m.key));
  if (!rows.length) return <p className="text-sm text-ink-2">—</p>;
  return (
    <ul className="divide-y divide-line">
      {rows.map((m) => (
        <li key={m.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="text-sm">{localized(m, i18n.language)}</span>
          <span className="flex flex-wrap gap-1">
            {m.actions.filter((a) => byModule.get(m.key)!.includes(a)).map((a) => <Badge key={a} tone="brand">{t(`perm.${a}`)}</Badge>)}
          </span>
        </li>
      ))}
    </ul>
  );
}
