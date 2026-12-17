import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useProfiles } from '../../lib/queries';
import type { AuditLog } from '../../lib/types';
import { Alert, Badge, Button, EmptyState, PageHeader, Spinner } from '../../components/ui';

const PAGE = 50;
const HIDDEN_KEYS = new Set(['updated_at']);

function diff(oldV: Record<string, unknown> | null, newV: Record<string, unknown> | null) {
  const keys = new Set([...Object.keys(oldV ?? {}), ...Object.keys(newV ?? {})]);
  return [...keys].filter((k) => !HIDDEN_KEYS.has(k) && JSON.stringify(oldV?.[k]) !== JSON.stringify(newV?.[k]))
    .map((k) => ({ key: k, before: oldV?.[k], after: newV?.[k] }));
}
const show = (v: unknown) => (v === undefined || v === null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export default function AuditLogs() {
  const { t, i18n } = useTranslation();
  const profiles = useProfiles();
  const [table, setTable] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<number | null>(null);

  const logs = useQuery({
    queryKey: ['audit', table, limit],
    queryFn: async () => {
      let q = supabase.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(limit);
      if (table) q = q.eq('table_name', table);
      const { data, error } = await q;
      if (error) throw error;
      return data as AuditLog[];
    },
  });
  const who = (id: string | null) => {
    if (!id) return t('audit.system');
    const p = profiles.data?.find((x) => x.id === id);
    return p ? (p.full_name || p.username || id) : id.slice(0, 8);
  };
  const fmt = (s: string) => new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(s));

  return (
    <>
      <PageHeader title={t('audit.title')} subtitle={t('audit.subtitle')} />
      <div className="card">
        <div className="p-4 border-b border-line">
          <select className="input w-auto" value={table} onChange={(e) => { setTable(e.target.value); setLimit(PAGE); }}>
            <option value="">{t('common.all')}</option>
            {['profiles', 'roles', 'role_permissions', 'user_permissions', 'riders', 'rider_accounts', 'employees', 'cities', 'delivery_platforms', 'import_history']
              .map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </div>
        {logs.isLoading ? <div className="p-10 flex justify-center"><Spinner /></div>
          : logs.error ? <div className="p-4"><Alert>{t('common.error')}</Alert></div>
          : !logs.data?.length ? <EmptyState title={t('common.noResults')} />
          : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr><th className="th">{t('audit.time')}</th><th className="th">{t('audit.user')}</th><th className="th">{t('audit.action')}</th><th className="th">{t('audit.table')}</th><th className="th">{t('audit.record')}</th><th className="th" /></tr></thead>
              <tbody>
                {logs.data.map((l) => {
                  const changes = diff(l.old_values, l.new_values);
                  return (
                    <Fragment key={l.id}>
                      <tr className="hover:bg-surface-muted/40">
                        <td className="td text-xs text-ink-2 whitespace-nowrap">{fmt(l.created_at)}</td>
                        <td className="td">{who(l.user_id)}</td>
                        <td className="td"><Badge tone={l.action === 'delete' ? 'danger' : l.action === 'insert' ? 'success' : 'neutral'}>{l.action}</Badge></td>
                        <td className="td font-mono text-xs" dir="ltr">{l.table_name ?? '—'}</td>
                        <td className="td font-mono text-xs" dir="ltr">{l.record_id?.slice(0, 8) ?? '—'}</td>
                        <td className="td text-end">
                          {(changes.length > 0 || l.details) && (
                            <button onClick={() => setOpen(open === l.id ? null : l.id)} className="text-ink-2 hover:text-ink" aria-label={t('audit.changes')}>
                              <ChevronDown className={`size-4 transition-transform ${open === l.id ? 'rotate-180' : ''}`} />
                            </button>
                          )}
                        </td>
                      </tr>
                      {open === l.id && (
                        <tr><td colSpan={6} className="td bg-surface-muted/40">
                          {changes.length > 0 && (
                            <table className="w-full text-xs" dir="ltr">
                              <thead><tr><th className="text-start p-1">field</th><th className="text-start p-1">{t('audit.before')}</th><th className="text-start p-1">{t('audit.after')}</th></tr></thead>
                              <tbody>{changes.map((c) => (
                                <tr key={c.key}><td className="p-1 font-mono">{c.key}</td><td className="p-1 text-danger break-all">{show(c.before)}</td><td className="p-1 text-success break-all">{show(c.after)}</td></tr>
                              ))}</tbody>
                            </table>
                          )}
                          {l.details && <pre className="text-xs mt-2" dir="ltr">{JSON.stringify(l.details, null, 2)}</pre>}
                        </td></tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            {logs.data.length === limit && <div className="p-4 flex justify-center"><Button variant="secondary" onClick={() => setLimit(limit + PAGE)}>+ {PAGE}</Button></div>}
          </div>
        )}
      </div>
    </>
  );
}
