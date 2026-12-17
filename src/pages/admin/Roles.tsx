import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { useAuth } from '../../lib/auth';
import { supabase } from '../../lib/supabase';
import { useModules, useProfiles, useRoles } from '../../lib/queries';
import { localized } from '../../i18n';
import { ALL_ACTIONS, type Role } from '../../lib/types';
import { Alert, Badge, Button, Field, Modal, PageHeader, Spinner } from '../../components/ui';

export default function Roles() {
  const { t, i18n } = useTranslation();
  const { profile: me } = useAuth();
  const editable = !!me?.is_super_admin;
  const roles = useRoles();
  const modules = useModules();
  const profiles = useProfiles();
  const qc = useQueryClient();
  const [pickedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const selectedId = pickedId ?? roles.data?.[0]?.id ?? null;
  const selected = roles.data?.find((r) => r.id === selectedId) ?? null;

  const rolePerms = useQuery({
    queryKey: ['role-perms', selectedId],
    enabled: !!selectedId,
    queryFn: async () => {
      const { data, error } = await supabase.from('role_permissions').select('module_key, action').eq('role_id', selectedId!);
      if (error) throw error;
      return new Set((data ?? []).map((r) => `${r.module_key}:${r.action}`));
    },
  });
  const current = draft ?? rolePerms.data ?? new Set<string>();

  const toggle = (k: string) => {
    const next = new Set(current);
    if (next.has(k)) next.delete(k); else next.add(k);
    setDraft(next);
  };
  const toggleRow = (moduleKey: string, actions: string[]) => {
    const next = new Set(current);
    const all = actions.every((a) => next.has(`${moduleKey}:${a}`));
    actions.forEach((a) => (all ? next.delete(`${moduleKey}:${a}`) : next.add(`${moduleKey}:${a}`)));
    setDraft(next);
  };

  const save = async () => {
    if (!selected || !draft) return;
    setBusy(true); setMsg(null);
    const before = rolePerms.data ?? new Set<string>();
    const toAdd = [...draft].filter((k) => !before.has(k)).map((k) => { const [module_key, action] = k.split(':'); return { role_id: selected.id, module_key, action }; });
    const toRemove = [...before].filter((k) => !draft.has(k));
    try {
      if (toAdd.length) { const { error } = await supabase.from('role_permissions').insert(toAdd); if (error) throw error; }
      for (const k of toRemove) {
        const [module_key, action] = k.split(':');
        const { error } = await supabase.from('role_permissions').delete().match({ role_id: selected.id, module_key, action });
        if (error) throw error;
      }
      await qc.invalidateQueries({ queryKey: ['role-perms', selected.id] });
      await qc.invalidateQueries({ queryKey: ['access-counts'] });
      setDraft(null);
      setMsg({ tone: 'success', text: t('common.saved') });
    } catch (e) {
      setMsg({ tone: 'danger', text: (e as Error).message });
    } finally { setBusy(false); }
  };

  const remove = async (r: Role) => {
    if (!window.confirm(t('roles.deleteConfirm'))) return;
    const { error } = await supabase.from('roles').delete().eq('id', r.id);
    if (error) return setMsg({ tone: 'danger', text: error.message });
    setSelectedId(null);
    await qc.invalidateQueries({ queryKey: ['roles'] });
  };

  const usersWith = (id: string) => profiles.data?.filter((p) => p.role_id === id).length ?? 0;

  return (
    <>
      <PageHeader title={t('roles.title')} subtitle={t('roles.subtitle')}
        actions={editable && <Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>{t('roles.newRole')}</Button>} />
      {!editable && <div className="mb-4"><Alert tone="info">{t('roles.superAdminOnly')}</Alert></div>}
      <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
        <div className="card p-2 h-fit">
          {roles.isLoading ? <div className="p-6 flex justify-center"><Spinner /></div> : roles.data?.map((r) => (
            <button key={r.id} onClick={() => { setSelectedId(r.id); setDraft(null); setMsg(null); }}
              className={clsx('w-full text-start rounded-lg px-3 py-2.5 mb-0.5 transition-colors',
                r.id === selectedId ? 'bg-brand-50 text-brand-800' : 'hover:bg-surface-muted')}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-sm">{localized(r, i18n.language)}</span>
                {r.is_system && <Badge>{t('roles.system')}</Badge>}
              </div>
              <div className="text-xs text-ink-2 mt-0.5">{t('roles.usersWithRole', { count: usersWith(r.id) })}</div>
            </button>
          ))}
        </div>

        {selected && (
          <div className="card">
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-line">
              <div>
                <h2 className="font-semibold">{localized(selected, i18n.language)}</h2>
                {selected.description && <p className="text-xs text-ink-2">{selected.description}</p>}
              </div>
              {editable && (
                <div className="flex gap-2">
                  {!selected.is_system && <Button variant="ghost" icon={<Trash2 className="size-4 text-danger" />} onClick={() => void remove(selected)}>{t('common.delete')}</Button>}
                  <Button disabled={!draft} loading={busy} onClick={() => void save()}>{t('common.save')}</Button>
                </div>
              )}
            </div>
            {msg && <div className="p-4 pb-0"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead><tr>
                  <th className="th">{t('roles.module')}</th>
                  {ALL_ACTIONS.map((a) => <th key={a} className="th text-center">{t(`perm.${a}`)}</th>)}
                </tr></thead>
                <tbody>
                  {modules.data?.map((m) => (
                    <tr key={m.key} className="hover:bg-surface-muted/40">
                      <td className="td">
                        <button type="button" disabled={!editable} onClick={() => toggleRow(m.key, m.actions)} className="text-start hover:text-brand-700 disabled:hover:text-ink">
                          {localized(m, i18n.language)}
                        </button>
                      </td>
                      {ALL_ACTIONS.map((a) => (
                        <td key={a} className="td text-center">
                          {m.actions.includes(a)
                            ? <input type="checkbox" aria-label={`${m.key} ${a}`} disabled={!editable} checked={current.has(`${m.key}:${a}`)} onChange={() => toggle(`${m.key}:${a}`)} className="size-4 accent-brand-600" />
                            : <span className="text-ink-3">·</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
      {creating && <CreateRoleModal onClose={(id) => { setCreating(false); if (id) { setSelectedId(id); setDraft(null); } }} />}
    </>
  );
}

function CreateRoleModal({ onClose }: { onClose: (createdId?: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [form, setForm] = useState({ name_ar: '', name_en: '', description: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    const { data, error: err } = await supabase.from('roles').insert({ ...form, description: form.description || null }).select('id').single();
    setBusy(false);
    if (err) return setError(err.message);
    await qc.invalidateQueries({ queryKey: ['roles'] });
    onClose(data.id);
  };
  return (
    <Modal open onClose={() => onClose()} title={t('roles.newRole')}
      footer={<><Button variant="secondary" onClick={() => onClose()}>{t('common.cancel')}</Button><Button type="submit" form="new-role" loading={busy}>{t('common.create')}</Button></>}>
      <form id="new-role" onSubmit={submit} className="space-y-4">
        <Field label={t('roles.nameAr')}><input className="input" dir="rtl" required value={form.name_ar} onChange={(e) => setForm({ ...form, name_ar: e.target.value })} /></Field>
        <Field label={t('roles.nameEn')}><input className="input" dir="ltr" required value={form.name_en} onChange={(e) => setForm({ ...form, name_en: e.target.value })} /></Field>
        <Field label={t('roles.description')}><input className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
        {error && <Alert>{error}</Alert>}
      </form>
    </Modal>
  );
}
