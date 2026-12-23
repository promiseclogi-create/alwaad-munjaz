import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Download, Pencil, Plus, Search } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { localized } from '../../i18n';
import { downloadText } from '../../lib/files';
import { toCsv } from '../../lib/riderImport';
import { iso } from '../../lib/dateRange';
import { docState, isValidSaudiId, nextEmployeeCode, type DocState } from '../../lib/employees';
import { Alert, Badge, Button, EmptyState, Field, Modal, PageHeader, Spinner } from '../../components/ui';

interface Employee {
  id: string; employee_code: string; full_name: string; full_name_ar: string | null; nationality: string | null;
  national_id: string | null; national_id_expiry: string | null; passport_number: string | null; passport_expiry: string | null;
  phone: string | null; email: string | null; department: string | null; job_title: string | null; joining_date: string | null;
  employment_status: string; city_id: string | null; profile_id: string | null; notes: string | null;
}
interface Ref { id: string; name_ar: string; name_en: string }
interface Account { id: string; full_name: string | null; username: string | null; account_type: string }

const STATUSES = ['active', 'on_leave', 'inactive', 'terminated'];
const COLS = 'id,employee_code,full_name,full_name_ar,nationality,national_id,national_id_expiry,passport_number,passport_expiry,phone,email,department,job_title,joining_date,employment_status,city_id,profile_id,notes';
const TODAY = iso(new Date());
const DOC_TONE: Record<DocState, 'danger' | 'warning' | 'success' | 'neutral'> = { expired: 'danger', soon: 'warning', ok: 'success', missing: 'neutral' };

export default function Employees() {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const lang = i18n.language;
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [city, setCity] = useState('');
  const [status, setStatus] = useState('active');
  const [docsOnly, setDocsOnly] = useState(false);
  const [editing, setEditing] = useState<Employee | 'new' | null>(null);

  const employees = useQuery({
    queryKey: ['employees'],
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select(COLS).order('employee_code');
      if (error) throw error;
      return data as Employee[];
    },
  });
  const cities = useQuery({ queryKey: ['cities-all'], queryFn: async () => (await supabase.from('cities').select('id,name_ar,name_en').order('name_en')).data as Ref[] });
  const accounts = useQuery({
    queryKey: ['employee-accounts'], enabled: can('users', 'view'),
    queryFn: async () => (await supabase.from('profiles').select('id,full_name,username,account_type').neq('account_type', 'rider').order('full_name')).data as Account[] ?? [],
  });

  const list = useMemo(() => employees.data ?? [], [employees.data]);
  const departments = useMemo(() => [...new Set(list.map((e) => e.department).filter(Boolean) as string[])].sort(), [list]);
  const cityName = (id: string | null) => { const c = cities.data?.find((x) => x.id === id); return c ? localized(c, lang) : null; };
  const worstDoc = (e: Employee) => {
    const s = [docState(e.national_id_expiry, TODAY), e.passport_number ? docState(e.passport_expiry, TODAY) : 'ok'];
    return s.includes('expired') ? 'expired' : s.includes('soon') ? 'soon' : 'ok';
  };
  const attention = list.filter((e) => e.employment_status !== 'terminated' && worstDoc(e) !== 'ok');

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return list.filter((e) =>
      (!dept || e.department === dept) && (!city || e.city_id === city) && (!status || e.employment_status === status) &&
      (!docsOnly || worstDoc(e) !== 'ok') &&
      (!needle || [e.employee_code, e.full_name, e.full_name_ar, e.national_id, e.phone, e.job_title].some((v) => v?.toLowerCase().includes(needle))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, q, dept, city, status, docsOnly]);

  const exportCsv = () => {
    downloadText(`employees-${TODAY}.csv`, toCsv(
      ['Employee code', 'English name', 'Arabic name', 'Department', 'Job title', 'City', 'Status', 'Joining date', 'Nationality', 'National ID / Iqama', 'Iqama expiry', 'Passport', 'Passport expiry', 'Phone', 'Email'],
      rows.map((e) => [e.employee_code, e.full_name, e.full_name_ar, e.department, e.job_title, cityName(e.city_id), e.employment_status, e.joining_date, e.nationality, e.national_id, e.national_id_expiry, e.passport_number, e.passport_expiry, e.phone, e.email])));
    void supabase.rpc('log_export', { p_module: 'employees', p_details: { count: rows.length } });
  };

  const docBadge = (expiry: string | null, show: boolean) => {
    if (!show) return <span className="text-ink-3">—</span>;
    const s = docState(expiry, TODAY);
    return <span className="inline-flex flex-col gap-0.5"><span className="tabular-nums" dir="ltr">{expiry ?? '—'}</span>{s !== 'ok' && <Badge tone={DOC_TONE[s]}>{t(`employees.doc.${s}`)}</Badge>}</span>;
  };

  return (
    <>
      <PageHeader title={t('nav.employees')} subtitle={t('employees.subtitle', { count: list.length })}
        actions={<div className="flex gap-2">
          {can('employees', 'export') && <Button variant="secondary" icon={<Download className="size-4" />} onClick={exportCsv}>CSV</Button>}
          {can('employees', 'create') && <Button icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>{t('employees.add')}</Button>}
        </div>} />

      {attention.length > 0 && (
        <div className="mb-4"><Alert tone="warning">
          <span className="inline-flex flex-wrap items-center gap-2"><AlertTriangle className="size-4 shrink-0" />
            {t('employees.attention', { count: attention.length })}
            <button type="button" className="underline" onClick={() => { setDocsOnly(true); setStatus(''); }}>{t('employees.showThem')}</button></span>
        </Alert></div>
      )}

      <div className="card">
        <div className="flex flex-wrap gap-3 p-4 border-b border-line">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="size-4 absolute top-3 start-3 text-ink-3" />
            <input className="input ps-9" placeholder={t('employees.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="input w-auto" value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">{t('employees.allDepartments')}</option>
            {departments.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <select className="input w-auto" value={city} onChange={(e) => setCity(e.target.value)}>
            <option value="">{t('dash.allCities')}</option>
            {cities.data?.map((c) => <option key={c.id} value={c.id}>{localized(c, lang)}</option>)}
          </select>
          <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t('common.all')}</option>
            {STATUSES.map((s) => <option key={s} value={s}>{t(`employees.status.${s}`)}</option>)}
          </select>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-brand-600" checked={docsOnly} onChange={(e) => setDocsOnly(e.target.checked)} />{t('employees.docsOnly')}</label>
        </div>
        {employees.isLoading ? <div className="p-10 flex justify-center"><Spinner /></div>
          : employees.error ? <div className="p-4"><Alert>{t('common.error')}</Alert></div>
            : !list.length ? <EmptyState title={t('employees.empty')} body={can('employees', 'create') ? t('employees.emptyBody') : undefined} />
              : !rows.length ? <EmptyState title={t('common.noResults')} /> : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead><tr>
                      <th className="th">{t('employees.f.employee_code')}</th><th className="th">{t('dash.table.name')}</th>
                      <th className="th">{t('employees.f.department')}</th><th className="th">{t('dash.city')}</th><th className="th">{t('common.status')}</th>
                      <th className="th">{t('employees.f.national_id_expiry')}</th><th className="th">{t('employees.f.passport_expiry')}</th><th className="th" />
                    </tr></thead>
                    <tbody>
                      {rows.map((e) => (
                        <tr key={e.id} className="hover:bg-surface-muted/40">
                          <td className="td tabular-nums" dir="ltr">{e.employee_code}</td>
                          <td className="td">
                            <div className="font-medium">{lang === 'ar' ? (e.full_name_ar || e.full_name) : e.full_name}</div>
                            <div className="text-xs text-ink-2">{e.job_title ?? ''}</div>
                          </td>
                          <td className="td">{e.department ?? '—'}</td>
                          <td className="td">{cityName(e.city_id) ?? '—'}</td>
                          <td className="td"><Badge tone={e.employment_status === 'active' ? 'success' : e.employment_status === 'on_leave' ? 'brand' : 'neutral'}>{t(`employees.status.${e.employment_status}`)}</Badge></td>
                          <td className="td text-sm">{docBadge(e.national_id_expiry, true)}</td>
                          <td className="td text-sm">{docBadge(e.passport_expiry, !!e.passport_number)}</td>
                          <td className="td text-end">{can('employees', 'edit') && <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing(e)}>{t('common.edit')}</Button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
      </div>
      {editing && (
        <EmployeeModal employee={editing === 'new' ? null : editing} suggestedCode={nextEmployeeCode(list.map((e) => e.employee_code))}
          departments={departments} cities={cities.data ?? []} accounts={accounts.data ?? null}
          linked={new Set(list.map((e) => e.profile_id).filter(Boolean) as string[])} onClose={() => setEditing(null)} />
      )}
    </>
  );
}

function EmployeeModal({ employee, suggestedCode, departments, cities, accounts, linked, onClose }: {
  employee: Employee | null; suggestedCode: string; departments: string[]; cities: Ref[]; accounts: Account[] | null; linked: Set<string>; onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const e0 = employee;
  const [f, setF] = useState({
    employee_code: e0?.employee_code ?? suggestedCode, full_name: e0?.full_name ?? '', full_name_ar: e0?.full_name_ar ?? '',
    department: e0?.department ?? '', job_title: e0?.job_title ?? '', city_id: e0?.city_id ?? '', employment_status: e0?.employment_status ?? 'active',
    joining_date: e0?.joining_date ?? '', nationality: e0?.nationality ?? '', national_id: e0?.national_id ?? '', national_id_expiry: e0?.national_id_expiry ?? '',
    passport_number: e0?.passport_number ?? '', passport_expiry: e0?.passport_expiry ?? '', phone: e0?.phone ?? '', email: e0?.email ?? '',
    profile_id: e0?.profile_id ?? '', notes: e0?.notes ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const nul = (v: string) => v.trim() || null;

  const save = async (ev: FormEvent) => {
    ev.preventDefault(); setError(null);
    if (f.national_id.trim() && !isValidSaudiId(f.national_id.trim())) return setError(t('riders.iqamaInvalid'));
    if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return setError(t('employees.emailInvalid'));
    setBusy(true);
    const row = {
      employee_code: f.employee_code.trim(), full_name: f.full_name.trim(), full_name_ar: nul(f.full_name_ar), department: nul(f.department),
      job_title: nul(f.job_title), city_id: f.city_id || null, employment_status: f.employment_status, joining_date: f.joining_date || null,
      nationality: nul(f.nationality), national_id: nul(f.national_id), national_id_expiry: f.national_id_expiry || null,
      passport_number: nul(f.passport_number)?.toUpperCase() ?? null, passport_expiry: f.passport_expiry || null,
      phone: nul(f.phone), email: nul(f.email)?.toLowerCase() ?? null, notes: nul(f.notes),
      ...(accounts ? { profile_id: f.profile_id || null } : {}),
    };
    try {
      const { error: e1 } = employee
        ? await supabase.from('employees').update(row).eq('id', employee.id)
        : await supabase.from('employees').insert(row);
      if (e1) {
        if (e1.code === '23505') {
          const m = e1.message + (e1.details ?? '');
          throw new Error(t(m.includes('passport') ? 'employees.dupPassport' : m.includes('national_id') ? 'riders.iqamaDuplicate' : m.includes('profile') ? 'employees.dupAccount' : 'employees.dupCode'));
        }
        throw new Error(e1.message);
      }
      await qc.invalidateQueries({ queryKey: ['employees'] });
      onClose();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  const F = (k: keyof typeof f, opts: { type?: string; dir?: 'ltr' | 'rtl'; required?: boolean; list?: string } = {}) => (
    <Field label={t(`employees.f.${k}`) + (opts.required ? ' *' : '')}>
      <input className="input" type={opts.type ?? 'text'} dir={opts.dir} required={opts.required} list={opts.list} value={f[k]} onChange={set(k)} />
    </Field>
  );

  return (
    <Modal open wide onClose={onClose} title={employee ? `${t('common.edit')}: ${employee.employee_code}` : t('employees.add')}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="employee-form" loading={busy}>{t('common.save')}</Button></>}>
      <form id="employee-form" onSubmit={save} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {F('employee_code', { dir: 'ltr', required: true })}
        {F('full_name', { dir: 'ltr', required: true })}
        {F('full_name_ar', { dir: 'rtl' })}
        {F('department', { list: 'emp-departments' })}
        <datalist id="emp-departments">{departments.map((d) => <option key={d} value={d} />)}</datalist>
        {F('job_title')}
        <Field label={t('dash.city')}>
          <select className="input" value={f.city_id} onChange={set('city_id')}>
            <option value="">—</option>
            {cities.map((c) => <option key={c.id} value={c.id}>{localized(c, i18n.language)}</option>)}
          </select>
        </Field>
        <Field label={t('common.status')}>
          <select className="input" value={f.employment_status} onChange={set('employment_status')}>
            {STATUSES.map((s) => <option key={s} value={s}>{t(`employees.status.${s}`)}</option>)}
          </select>
        </Field>
        {F('joining_date', { type: 'date', dir: 'ltr' })}
        {F('nationality')}
        {F('national_id', { dir: 'ltr' })}
        {F('national_id_expiry', { type: 'date', dir: 'ltr' })}
        <div className="hidden lg:block" />
        {F('passport_number', { dir: 'ltr' })}
        {F('passport_expiry', { type: 'date', dir: 'ltr' })}
        <div className="hidden lg:block" />
        {F('phone', { dir: 'ltr', type: 'tel' })}
        {F('email', { dir: 'ltr', type: 'email' })}
        {accounts ? (
          <Field label={t('employees.f.profile_id')} hint={t('employees.accountHint')}>
            <select className="input" value={f.profile_id} onChange={set('profile_id')}>
              <option value="">{t('employees.noAccount')}</option>
              {accounts.filter((a) => a.id === f.profile_id || !linked.has(a.id)).map((a) => <option key={a.id} value={a.id}>{a.full_name || a.username}{a.username ? ` (${a.username})` : ''}</option>)}
            </select>
          </Field>
        ) : <div />}
        <div className="sm:col-span-2 lg:col-span-3"><Field label={t('employees.f.notes')}><textarea className="input h-20 py-2" value={f.notes} onChange={set('notes')} /></Field></div>
        {error && <div className="sm:col-span-2 lg:col-span-3"><Alert>{error}</Alert></div>}
      </form>
    </Modal>
  );
}
