import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Search, ShieldCheck, UserPlus, Power } from 'lucide-react';
import clsx from 'clsx';
import { useAuth } from '../../lib/auth';
import { adminUsers, supabase } from '../../lib/supabase';
import { useEffectivePermissions, useModules, useProfiles, useRoles } from '../../lib/queries';
import { localized } from '../../i18n';
import type { AccountType, PermissionAction, Profile } from '../../lib/types';
import { Alert, Badge, Button, EmptyState, Field, Modal, PageHeader, Spinner } from '../../components/ui';
import PermissionSummary from '../../components/PermissionSummary';

const fmtDate = (s: string | null, lang: string) =>
  s ? new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(s)) : null;

export default function Users() {
  const { t, i18n } = useTranslation();
  const { can, profile: me } = useAuth();
  const profiles = useProfiles();
  const roles = useRoles();
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'pending'>('all');
  const [creating, setCreating] = useState(false);
  const [resetFor, setResetFor] = useState<Profile | null>(null);
  const [permsFor, setPermsFor] = useState<Profile | null>(null);
  const [bulkPw, setBulkPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();

  // number of effective modules per user (for the "Access" column)
  const counts = useQuery({
    queryKey: ['access-counts', profiles.data?.map((p) => p.id).join()],
    enabled: !!profiles.data?.length,
    queryFn: async () => {
      const out: Record<string, number> = {};
      await Promise.all((profiles.data ?? []).map(async (p) => {
        const { data } = await supabase.rpc('user_effective_permissions', { p_user: p.id });
        out[p.id] = new Set((data ?? []).map((r: { module_key: string }) => r.module_key)).size;
      }));
      return out;
    },
  });

  const roleName = (id: string | null) => {
    const r = roles.data?.find((x) => x.id === id);
    return r ? localized(r, i18n.language) : null;
  };

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (profiles.data ?? []).filter((p) =>
      (statusFilter === 'all' || p.status === statusFilter) &&
      (!needle || [p.full_name, p.username, p.email, p.account_code, p.department].some((v) => v?.toLowerCase().includes(needle))));
  }, [profiles.data, q, statusFilter]);

  const toggleStatus = async (p: Profile) => {
    const next = p.status === 'active' ? 'inactive' : 'active';
    if (next === 'inactive' && !window.confirm(t('users.confirmDeactivate'))) return;
    setError(null);
    try {
      await adminUsers({ action: 'set_status', user_id: p.id, status: next });
      await qc.invalidateQueries({ queryKey: ['profiles'] });
    } catch (e) {
      setError(t(`users.errors.${(e as Error).message}`, { defaultValue: (e as Error).message }));
    }
  };

  return (
    <>
      <PageHeader title={t('users.title')} subtitle={t('users.subtitle')}
        actions={<>
          {me?.is_super_admin && <Button variant="secondary" icon={<KeyRound className="size-4" />} onClick={() => setBulkPw(true)}>{t('users.bulkRiderPw')}</Button>}
          {can('users', 'create') && <Button icon={<UserPlus className="size-4" />} onClick={() => setCreating(true)}>{t('users.newUser')}</Button>}
        </>} />
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      <div className="card">
        <div className="flex flex-wrap gap-3 p-4 border-b border-line">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="size-4 absolute top-3 start-3 text-ink-3" />
            <input className="input ps-9" placeholder={t('common.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="input w-auto" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}>
            <option value="all">{t('common.all')}</option>
            <option value="active">{t('common.active')}</option>
            <option value="inactive">{t('common.inactive')}</option>
            <option value="pending">{t('common.pending')}</option>
          </select>
        </div>
        {profiles.isLoading ? <div className="p-10 flex justify-center"><Spinner /></div>
          : profiles.error ? <div className="p-4"><Alert>{t('common.error')}</Alert></div>
          : !rows.length ? <EmptyState title={t('common.noResults')} />
          : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr>
                <th className="th">{t('users.name')}</th><th className="th">{t('users.accountId')}</th><th className="th">{t('users.department')}</th>
                <th className="th">{t('users.role')}</th><th className="th">{t('common.status')}</th><th className="th">{t('users.lastLogin')}</th>
                <th className="th">{t('users.permissions')}</th><th className="th text-end">{t('common.actions')}</th>
              </tr></thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id} className="hover:bg-surface-muted/40">
                    <td className="td">
                      <div className="font-medium">{p.full_name || '—'}</div>
                      <div className="text-xs text-ink-2" dir="ltr">{p.username}{p.email ? ` · ${p.email}` : ''}</div>
                    </td>
                    <td className="td tabular-nums" dir="ltr">{p.account_code ?? '—'}</td>
                    <td className="td">{p.department ?? '—'}</td>
                    <td className="td">
                      {p.is_super_admin ? <Badge tone="warning">{t('users.superAdmin')}</Badge>
                        : p.is_admin ? <Badge tone="brand">{t('users.admin')}</Badge>
                        : roleName(p.role_id) ?? <span className="text-ink-3">{t('users.noRole')}</span>}
                    </td>
                    <td className="td">
                      <Badge tone={p.status === 'active' ? 'success' : p.status === 'pending' ? 'warning' : 'danger'}>{t(`common.${p.status}`)}</Badge>
                    </td>
                    <td className="td text-ink-2 text-xs">{fmtDate(p.last_login_at, i18n.language) ?? t('common.never')}</td>
                    <td className="td text-ink-2 text-xs">{counts.data ? t('users.modulesCount', { count: counts.data[p.id] ?? 0 }) : '…'}</td>
                    <td className="td">
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" icon={<ShieldCheck className="size-4" />} onClick={() => setPermsFor(p)} title={t('users.managePermissions')} />
                        {can('users', 'edit') && <Button size="sm" variant="ghost" icon={<KeyRound className="size-4" />} onClick={() => setResetFor(p)} title={t('users.resetPassword')} />}
                        {me?.is_super_admin && p.id !== me.id && (
                          <Button size="sm" variant="ghost" icon={<Power className={clsx('size-4', p.status === 'active' ? 'text-danger' : 'text-success')} />}
                            onClick={() => void toggleStatus(p)} title={p.status === 'active' ? t('users.deactivate') : t('users.activate')} />
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {creating && <CreateUserModal onClose={() => setCreating(false)} />}
      {resetFor && <ResetPasswordModal user={resetFor} onClose={() => setResetFor(null)} />}
      {bulkPw && <BulkRiderPasswordModal onClose={() => setBulkPw(false)} />}
      {permsFor && <UserPermissionsModal user={permsFor} onClose={() => setPermsFor(null)} />}
    </>
  );
}

function CreateUserModal({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { profile: me } = useAuth();
  const roles = useRoles();
  const qc = useQueryClient();
  const [form, setForm] = useState({ full_name: '', username: '', email: '', phone: '', department: '', account_code: '', account_type: 'employee' as AccountType, role_id: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await adminUsers({
        action: 'create_user', ...form,
        email: form.email || null, phone: form.phone || null, department: form.department || null,
        account_code: form.account_code || null, role_id: form.role_id || null,
      });
      await qc.invalidateQueries({ queryKey: ['profiles'] });
      onClose();
    } catch (err) {
      setError(t(`users.errors.${(err as Error).message}`, { defaultValue: (err as Error).message }));
    } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={t('users.newUser')}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="create-user" loading={busy}>{t('common.create')}</Button></>}>
      <form id="create-user" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label={t('users.name')}><input className="input" required value={form.full_name} onChange={set('full_name')} /></Field></div>
        <Field label={t('users.username')}><input className="input" dir="ltr" required value={form.username} onChange={set('username')} /></Field>
        <Field label={t('users.accountId')}><input className="input" dir="ltr" value={form.account_code} onChange={set('account_code')} /></Field>
        <Field label={t('users.email')}><input className="input" dir="ltr" type="email" value={form.email} onChange={set('email')} /></Field>
        <Field label={t('users.phone')}><input className="input" dir="ltr" value={form.phone} onChange={set('phone')} /></Field>
        <Field label={t('users.department')}><input className="input" value={form.department} onChange={set('department')} /></Field>
        <Field label={t('users.type')}>
          <select className="input" value={form.account_type} onChange={set('account_type')}>
            <option value="employee">{t('users.types.employee')}</option>
            <option value="rider">{t('users.types.rider')}</option>
            {me?.is_super_admin && <option value="admin">{t('users.types.admin')}</option>}
          </select>
        </Field>
        {me?.is_super_admin && (
          <div className="sm:col-span-2"><Field label={t('users.role')}>
            <select className="input" value={form.role_id} onChange={set('role_id')}>
              <option value="">{t('users.noRole')}</option>
              {roles.data?.map((r) => <option key={r.id} value={r.id}>{localized(r, i18n.language)}</option>)}
            </select>
          </Field></div>
        )}
        <div className="sm:col-span-2"><Field label={t('users.tempPassword')} hint={t('users.tempPasswordHint')}>
          <input className="input" dir="ltr" type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={set('password')} />
        </Field></div>
        {error && <div className="sm:col-span-2"><Alert>{error}</Alert></div>}
      </form>
    </Modal>
  );
}

function ResetPasswordModal({ user, onClose }: { user: Profile; onClose: () => void }) {
  const { t } = useTranslation();
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await adminUsers({ action: 'reset_password', user_id: user.id, password: pw }); setDone(true); setPw(''); }
    catch (err) { setError(t(`users.errors.${(err as Error).message}`, { defaultValue: (err as Error).message })); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`${t('users.resetPassword')}: ${user.full_name || user.username}`}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>{!done && <Button type="submit" form="reset-pw" loading={busy}>{t('common.save')}</Button>}</>}>
      {done ? <Alert tone="success">{t('common.saved')}</Alert> : (
        <form id="reset-pw" onSubmit={submit} className="space-y-4">
          <Field label={t('users.tempPassword')} hint={t('users.tempPasswordHint')}>
            <input className="input" dir="ltr" type="password" autoComplete="new-password" minLength={8} required value={pw} onChange={(e) => setPw(e.target.value)} />
          </Field>
          {error && <Alert>{error}</Alert>}
        </form>
      )}
    </Modal>
  );
}

function BulkRiderPasswordModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ updated: number; failed: number } | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { setDone(await adminUsers<{ updated: number; failed: number }>({ action: 'reset_unused_rider_passwords', password: pw })); setPw(''); }
    catch (err) { setError(t(`users.errors.${(err as Error).message}`, { defaultValue: (err as Error).message })); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={t('users.bulkRiderPw')}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>{!done && <Button type="submit" form="bulk-pw" loading={busy}>{t('common.save')}</Button>}</>}>
      {done ? <Alert tone="success">{t('users.bulkRiderPwDone', { count: done.updated })}</Alert> : (
        <form id="bulk-pw" onSubmit={submit} className="space-y-4">
          <p className="text-sm text-ink-2">{t('users.bulkRiderPwHint')}</p>
          <Field label={t('users.tempPassword')}>
            <input className="input" dir="ltr" type="password" autoComplete="new-password" minLength={8} required value={pw} onChange={(e) => setPw(e.target.value)} />
          </Field>
          {error && <Alert>{error}</Alert>}
        </form>
      )}
    </Modal>
  );
}

type OverrideState = 'role' | 'grant' | 'revoke';

function UserPermissionsModal({ user, onClose }: { user: Profile; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { profile: me } = useAuth();
  const modules = useModules();
  const roles = useRoles();
  const effective = useEffectivePermissions(user.id);
  const qc = useQueryClient();
  const editable = !!me?.is_super_admin && user.id !== me.id && !user.is_super_admin;
  const [roleId, setRoleId] = useState(user.role_id ?? '');
  const [isAdmin, setIsAdmin] = useState(user.is_admin);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const overrides = useQuery({
    queryKey: ['user-overrides', user.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('user_permissions').select('module_key, action, granted').eq('user_id', user.id);
      if (error) throw error;
      const m: Record<string, OverrideState> = {};
      (data ?? []).forEach((r) => { m[`${r.module_key}:${r.action}`] = r.granted ? 'grant' : 'revoke'; });
      return m;
    },
  });
  const [draft, setDraft] = useState<Record<string, OverrideState> | null>(null);
  const current = draft ?? overrides.data ?? {};

  const cycle = (k: string) => {
    const order: OverrideState[] = ['role', 'grant', 'revoke'];
    const next = order[(order.indexOf(current[k] ?? 'role') + 1) % 3];
    setDraft({ ...current, [k]: next });
  };

  const save = async () => {
    setBusy(true); setError(null);
    try {
      if (roleId !== (user.role_id ?? '') || isAdmin !== user.is_admin) {
        const { error: e1 } = await supabase.from('profiles').update({ role_id: roleId || null, is_admin: isAdmin }).eq('id', user.id);
        if (e1) throw e1;
      }
      if (draft) {
        const before = overrides.data ?? {};
        const keys = new Set([...Object.keys(before), ...Object.keys(draft)]);
        for (const k of keys) {
          const [module_key, action] = k.split(':');
          const b = before[k] ?? 'role'; const a = draft[k] ?? 'role';
          if (a === b) continue;
          if (a === 'role') {
            const { error: e } = await supabase.from('user_permissions').delete().match({ user_id: user.id, module_key, action });
            if (e) throw e;
          } else {
            const { error: e } = await supabase.from('user_permissions').upsert({ user_id: user.id, module_key, action, granted: a === 'grant', created_by: me?.id });
            if (e) throw e;
          }
        }
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['profiles'] }),
        qc.invalidateQueries({ queryKey: ['user-overrides', user.id] }),
        qc.invalidateQueries({ queryKey: ['effective', user.id] }),
        qc.invalidateQueries({ queryKey: ['access-counts'] }),
      ]);
      setDraft(null);
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  const actions: PermissionAction[] = ['view', 'create', 'edit', 'delete', 'approve', 'export'];

  return (
    <Modal open wide onClose={onClose} title={`${t('users.managePermissions')}: ${user.full_name || user.username}`}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>{editable && <Button loading={busy} onClick={() => void save()}>{t('common.save')}</Button>}</>}>
      <div className="grid gap-6 lg:grid-cols-[1fr_280px]">
        <div>
          {!editable && <div className="mb-4"><Alert tone="info">{t('roles.superAdminOnly')}</Alert></div>}
          <div className="grid gap-4 sm:grid-cols-2 mb-5">
            <Field label={t('users.role')}>
              <select className="input" disabled={!editable} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
                <option value="">{t('users.noRole')}</option>
                {roles.data?.map((r) => <option key={r.id} value={r.id}>{localized(r, i18n.language)}</option>)}
              </select>
            </Field>
            <label className="flex items-center gap-2 mt-7 text-sm">
              <input type="checkbox" disabled={!editable} checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} className="size-4 accent-brand-600" />
              {t('users.admin')}
            </label>
          </div>
          <h3 className="font-medium mb-1">{t('users.overrides')}</h3>
          <p className="text-xs text-ink-2 mb-3">{t('users.overridesHint')}</p>
          <div className="overflow-x-auto border border-line rounded-lg">
            <table className="w-full">
              <thead><tr><th className="th">{t('roles.module')}</th>{actions.map((a) => <th key={a} className="th text-center">{t(`perm.${a}`)}</th>)}</tr></thead>
              <tbody>
                {modules.data?.map((m) => (
                  <tr key={m.key}>
                    <td className="td whitespace-nowrap">{localized(m, i18n.language)}</td>
                    {actions.map((a) => {
                      const k = `${m.key}:${a}`;
                      if (!m.actions.includes(a)) return <td key={a} className="td text-center text-ink-3">·</td>;
                      const s = current[k] ?? 'role';
                      return (
                        <td key={a} className="td text-center">
                          <button type="button" disabled={!editable} onClick={() => cycle(k)}
                            className={clsx('min-w-[52px] rounded-md px-1.5 py-1 text-[11px] font-medium border',
                              s === 'role' && 'border-line text-ink-3',
                              s === 'grant' && 'border-success bg-success-soft text-success',
                              s === 'revoke' && 'border-danger bg-danger-soft text-danger')}>
                            {s === 'role' ? t('users.fromRole') : s === 'grant' ? t('users.grant') : t('users.revoke')}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {error && <div className="mt-3"><Alert>{error}</Alert></div>}
        </div>
        <div>
          <h3 className="font-medium mb-2">{t('users.accessSummary')}</h3>
          {effective.isLoading ? <Spinner /> : <PermissionSummary modules={modules.data ?? []} perms={effective.data ?? []} />}
        </div>
      </div>
    </Modal>
  );
}
