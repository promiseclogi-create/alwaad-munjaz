import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { CheckCircle2, Download, Paperclip, Pencil, Plus, Repeat, Tags, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { localized } from '../../i18n';
import { downloadText } from '../../lib/files';
import { toCsv } from '../../lib/riderImport';
import { iso } from '../../lib/dateRange';
import { Alert, Badge, Button, EmptyState, Field, Modal, PageHeader, Spinner } from '../../components/ui';
import { openFinanceFile, sar, uploadFinanceFile, useCategories, useMoneyAccounts, useRefs, type Category } from './shared';

type Kind = 'income' | 'expenses';
interface Rec {
  id: string; date: string; category_id: string; city_id: string | null; platform_id?: string | null; department?: string | null; vendor?: string | null;
  description: string | null; amount: number; status: string; due_date: string | null; done_date: string | null; account_id: string | null;
  reference: string | null; attachment_path: string | null; is_recurring?: boolean; recur_every?: string | null; repeated_from?: string | null;
}

const CFG = {
  income: { table: 'income', dateCol: 'income_date', done: 'received', pending: 'outstanding', doneCol: 'received_date', cat: 'income' as const },
  expenses: { table: 'expenses', dateCol: 'expense_date', done: 'paid', pending: 'unpaid', doneCol: 'paid_date', cat: 'expense' as const },
};
const TODAY = iso(new Date());
const MONTH_START = TODAY.slice(0, 8) + '01';

export default function MoneyRecords({ kind }: { kind: Kind }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { can } = useAuth();
  const qc = useQueryClient();
  const c = CFG[kind];
  const [from, setFrom] = useState(MONTH_START);
  const [to, setTo] = useState(TODAY);
  const [cat, setCat] = useState('');
  const [status, setStatus] = useState('');
  const [city, setCity] = useState('');
  const [dept, setDept] = useState('');
  const [editing, setEditing] = useState<Rec | 'new' | null>(null);
  const [cats, setCats] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const records = useQuery({ queryKey: [kind, from, to], queryFn: async () => {
    const { data, error } = await supabase.from(c.table).select('*').gte(c.dateCol, from).lte(c.dateCol, to).order(c.dateCol, { ascending: false });
    if (error) throw error;
    return (data as Record<string, unknown>[]).map((r) => ({ ...r, date: r[c.dateCol], done_date: r[c.doneCol], amount: Number(r.amount) }) as Rec);
  } });
  // outstanding / unpaid from any date, so nothing old is forgotten
  const open = useQuery({ queryKey: [kind, 'open'], queryFn: async () => {
    const { data, error } = await supabase.from(c.table).select('amount,due_date').eq('status', c.pending); if (error) throw error;
    const rows = data as { amount: number; due_date: string | null }[];
    return { total: rows.reduce((a, r) => a + Number(r.amount), 0), count: rows.length, overdue: rows.filter((r) => r.due_date && r.due_date < TODAY).length };
  } });
  const categories = useCategories();
  const accounts = useMoneyAccounts();
  const cities = useRefs('cities');
  const platforms = useRefs('delivery_platforms');
  const myCats = (categories.data ?? []).filter((x) => x.kind === c.cat);
  const nameOf = (list: { id: string; name_ar: string; name_en: string }[] | undefined, id: string | null | undefined) => { const x = list?.find((y) => y.id === id); return x ? localized(x, lang) : '—'; };

  const rows = useMemo(() => (records.data ?? []).filter((r) => (!cat || r.category_id === cat) && (!status || r.status === status) && (!city || r.city_id === city) && (!dept || r.department === dept)),
    [records.data, cat, status, city, dept]);
  const departments = useMemo(() => [...new Set((records.data ?? []).map((r) => r.department).filter(Boolean) as string[])].sort(), [records.data]);
  const total = rows.reduce((a, r) => a + r.amount, 0);
  const doneTotal = rows.filter((r) => r.status === c.done).reduce((a, r) => a + r.amount, 0);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: [kind] }), qc.invalidateQueries({ queryKey: ['finance-report'] })]);

  const markDone = async (r: Rec) => {
    setError(null);
    const { error: e } = await supabase.from(c.table).update({ status: c.done, [c.doneCol]: TODAY }).eq('id', r.id);
    if (e) setError(e.message); else await refresh();
  };
  const remove = async (r: Rec) => {
    setError(null);
    const { error: e } = await supabase.from(c.table).delete().eq('id', r.id);
    if (e) setError(e.message); else await refresh();
  };
  const repeat = async (r: Rec) => {
    setError(null);
    const { error: e } = await supabase.rpc('repeat_expense', { p_expense: r.id });
    if (e) setError(e.message); else await refresh();
  };
  const exportCsv = () => {
    downloadText(`${kind}-${from}-${to}.csv`, toCsv(
      ['Date', 'Category', 'Description', kind === 'expenses' ? 'Vendor' : 'Platform', 'City', kind === 'expenses' ? 'Department' : 'Reference', 'Amount', 'Status', 'Due date', kind === 'income' ? 'Received date' : 'Paid date', 'Account'],
      rows.map((r) => [r.date, nameOf(myCats, r.category_id), r.description ?? '', kind === 'expenses' ? r.vendor ?? '' : nameOf(platforms.data, r.platform_id), nameOf(cities.data, r.city_id),
        kind === 'expenses' ? r.department ?? '' : r.reference ?? '', r.amount.toFixed(2), r.status, r.due_date ?? '', r.done_date ?? '', accounts.data?.find((a) => a.id === r.account_id)?.name ?? ''])));
    void supabase.rpc('log_export', { p_module: kind, p_details: { from, to, count: rows.length } });
  };

  const k = `fin.${kind}`;
  return (
    <>
      <PageHeader title={t(`${k}.title`)} subtitle={t(`${k}.subtitle`)}
        actions={<div className="flex flex-wrap gap-2">
          {can(kind, 'edit') && <Button variant="secondary" icon={<Tags className="size-4" />} onClick={() => setCats(true)}>{t('fin.categories')}</Button>}
          {can(kind, 'export') && <Button variant="secondary" icon={<Download className="size-4" />} onClick={exportCsv}>CSV</Button>}
          {can(kind, 'create') && <Button icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>{t(`${k}.add`)}</Button>}
        </div>} />

      <div className="grid gap-4 grid-cols-1 sm:grid-cols-3 mb-6">
        <div className="card p-4"><div className="text-xs text-ink-2">{t('fin.totalPeriod')}</div><div className="text-xl font-semibold tabular-nums" dir="ltr">{sar(total)}</div></div>
        <div className="card p-4"><div className="text-xs text-ink-2">{t(`${k}.doneTotal`)}</div><div className="text-xl font-semibold tabular-nums text-success" dir="ltr">{sar(doneTotal)}</div></div>
        <div className="card p-4"><div className="text-xs text-ink-2">{t(`${k}.openAll`)}</div>
          <div className="text-xl font-semibold tabular-nums text-warning" dir="ltr">{sar(open.data?.total ?? 0)}</div>
          {!!open.data?.overdue && <div className="text-xs text-danger mt-1">{t('fin.overdue', { count: open.data.overdue })}</div>}
        </div>
      </div>

      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {!accounts.data?.length && accounts.isSuccess && <div className="mb-4"><Alert tone="info">{t('fin.noAccounts')}</Alert></div>}

      <div className="card">
        <div className="flex flex-wrap items-end gap-3 p-4 border-b border-line">
          <label><span className="label">{t('fin.from')}</span><input type="date" className="input w-40" dir="ltr" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label><span className="label">{t('fin.to')}</span><input type="date" className="input w-40" dir="ltr" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label><span className="label">{t('fin.category')}</span><select className="input w-48" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">{t('fin.all')}</option>{myCats.map((x) => <option key={x.id} value={x.id}>{localized(x, lang)}</option>)}</select></label>
          <label><span className="label">{t('fin.status')}</span><select className="input w-40" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t('fin.all')}</option><option value={c.done}>{t(`fin.st.${c.done}`)}</option><option value={c.pending}>{t(`fin.st.${c.pending}`)}</option></select></label>
          <label><span className="label">{t('fin.city')}</span><select className="input w-40" value={city} onChange={(e) => setCity(e.target.value)}><option value="">{t('fin.all')}</option>{cities.data?.map((x) => <option key={x.id} value={x.id}>{localized(x, lang)}</option>)}</select></label>
          {kind === 'expenses' && <label><span className="label">{t('fin.department')}</span><select className="input w-40" value={dept} onChange={(e) => setDept(e.target.value)}><option value="">{t('fin.all')}</option>{departments.map((d) => <option key={d} value={d}>{d}</option>)}</select></label>}
        </div>
        {records.isLoading ? <div className="p-10 flex justify-center"><Spinner /></div> : !rows.length ? (
          <EmptyState title={t(`${k}.empty`)} body={t('fin.emptyBody')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr>
                <th className="th">{t('fin.date')}</th><th className="th">{t('fin.category')}</th><th className="th">{t('fin.description')}</th>
                <th className="th">{kind === 'expenses' ? t('fin.vendor') : t('fin.platform')}</th><th className="th">{t('fin.city')}</th>
                <th className="th">{t('fin.amount')}</th><th className="th">{t('fin.status')}</th><th className="th" />
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="td tabular-nums text-sm" dir="ltr">{r.date}</td>
                    <td className="td text-sm">{nameOf(myCats, r.category_id)}{r.is_recurring && <Badge tone="neutral"><span className="inline-flex items-center gap-1"><Repeat className="size-3" />{t(`fin.every.${r.recur_every}`)}</span></Badge>}</td>
                    <td className="td text-sm">{r.description ?? ''}{kind === 'expenses' && r.department && <div className="text-xs text-ink-3">{r.department}</div>}</td>
                    <td className="td text-sm">{kind === 'expenses' ? r.vendor ?? '' : r.platform_id ? nameOf(platforms.data, r.platform_id) : ''}</td>
                    <td className="td text-sm">{r.city_id ? nameOf(cities.data, r.city_id) : ''}</td>
                    <td className="td tabular-nums font-semibold" dir="ltr">{sar(r.amount)}</td>
                    <td className="td">
                      <Badge tone={r.status === c.done ? 'success' : r.due_date && r.due_date < TODAY ? 'danger' : 'warning'}>{t(`fin.st.${r.status}`)}</Badge>
                      <div className="text-xs text-ink-3 mt-0.5" dir="ltr">{r.status === c.done ? r.done_date : r.due_date ? `${t('fin.due')} ${r.due_date}` : ''}</div>
                    </td>
                    <td className="td">
                      <div className="flex items-center gap-1 justify-end">
                        {r.attachment_path && <button type="button" title={t('fin.attachment')} className="p-1.5 text-ink-2 hover:text-brand-600" onClick={() => void openFinanceFile(r.attachment_path!).catch((e) => setError(e.message))}><Paperclip className="size-4" /></button>}
                        {r.status !== c.done && can(kind, 'edit') && <button type="button" title={t(`${k}.markDone`)} className="p-1.5 text-ink-2 hover:text-success" onClick={() => void markDone(r)}><CheckCircle2 className="size-4" /></button>}
                        {kind === 'expenses' && r.is_recurring && can(kind, 'create') && <button type="button" title={t('fin.expenses.repeat')} className="p-1.5 text-ink-2 hover:text-brand-600" onClick={() => void repeat(r)}><Repeat className="size-4" /></button>}
                        {can(kind, 'edit') && <button type="button" title={t('common.edit')} className="p-1.5 text-ink-2 hover:text-brand-600" onClick={() => setEditing(r)}><Pencil className="size-4" /></button>}
                        {can(kind, 'delete') && <button type="button" title={t('common.delete')} className="p-1.5 text-ink-2 hover:text-danger" onClick={() => { if (window.confirm(t('fin.confirmDelete'))) void remove(r); }}><Trash2 className="size-4" /></button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {editing && <RecordForm kind={kind} rec={editing === 'new' ? null : editing} categories={myCats} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await refresh(); }} />}
      {cats && <CategoriesModal kind={c.cat} list={myCats} onClose={() => setCats(false)} />}
    </>
  );
}

function RecordForm({ kind, rec, categories, onClose, onSaved }: { kind: Kind; rec: Rec | null; categories: Category[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const c = CFG[kind];
  const accounts = useMoneyAccounts();
  const cities = useRefs('cities');
  const platforms = useRefs('delivery_platforms');
  const [f, setF] = useState({
    date: rec?.date ?? TODAY, category_id: rec?.category_id ?? categories.find((x) => x.is_active)?.id ?? '', amount: rec ? String(rec.amount) : '',
    description: rec?.description ?? '', status: rec?.status ?? c.done, done_date: rec?.done_date ?? TODAY, due_date: rec?.due_date ?? '',
    account_id: rec?.account_id ?? '', city_id: rec?.city_id ?? '', platform_id: rec?.platform_id ?? '', department: rec?.department ?? '',
    vendor: rec?.vendor ?? '', reference: rec?.reference ?? '', is_recurring: rec?.is_recurring ?? false, recur_every: rec?.recur_every ?? 'monthly',
  });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f, v: string | boolean) => setF((o) => ({ ...o, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    const amount = Number(f.amount);
    if (!Number.isFinite(amount) || amount <= 0) return setError(t('fin.amountInvalid'));
    if (!f.category_id) return setError(t('fin.categoryRequired'));
    const done = f.status === c.done;
    const row: Record<string, unknown> = {
      [c.dateCol]: f.date, category_id: f.category_id, amount: Math.round(amount * 100) / 100, description: f.description.trim() || null,
      status: f.status, [c.doneCol]: done ? f.done_date : null, due_date: done ? null : f.due_date || null, account_id: f.account_id || null,
      city_id: f.city_id || null, reference: f.reference.trim() || null,
      ...(kind === 'income' ? { platform_id: f.platform_id || null } : {
        department: f.department.trim() || null, vendor: f.vendor.trim() || null, is_recurring: f.is_recurring, recur_every: f.is_recurring ? f.recur_every : null,
      }),
    };
    setBusy(true);
    try {
      let id = rec?.id;
      if (id) { const { error: e1 } = await supabase.from(c.table).update(row).eq('id', id); if (e1) throw e1; }
      else { const { data, error: e1 } = await supabase.from(c.table).insert(row).select('id').single(); if (e1) throw e1; id = data.id as string; }
      if (file && id) {
        const path = await uploadFinanceFile(kind, id, file);
        const { error: e2 } = await supabase.from(c.table).update({ attachment_path: path }).eq('id', id); if (e2) throw e2;
      }
      await onSaved();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <Modal open wide onClose={onClose} title={t(rec ? `fin.${kind}.edit` : `fin.${kind}.add`)}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button><Button loading={busy} type="submit" form="fin-form">{t('common.save')}</Button></>}>
      <form id="fin-form" onSubmit={(e) => void submit(e)} className="grid gap-4 sm:grid-cols-2">
        <Field label={t('fin.date')}><input type="date" required className="input" dir="ltr" value={f.date} onChange={(e) => set('date', e.target.value)} /></Field>
        <Field label={t('fin.amount')}><input type="number" required min={0.01} step="0.01" className="input" dir="ltr" value={f.amount} onChange={(e) => set('amount', e.target.value)} /></Field>
        <Field label={t('fin.category')}><select required className="input" value={f.category_id} onChange={(e) => set('category_id', e.target.value)}>
          <option value="" disabled>—</option>{categories.filter((x) => x.is_active || x.id === f.category_id).map((x) => <option key={x.id} value={x.id}>{localized(x, lang)}</option>)}</select></Field>
        <Field label={t('fin.status')}><select className="input" value={f.status} onChange={(e) => set('status', e.target.value)}>
          <option value={c.done}>{t(`fin.st.${c.done}`)}</option><option value={c.pending}>{t(`fin.st.${c.pending}`)}</option></select></Field>
        {f.status === c.done
          ? <Field label={t(`fin.${kind}.doneDate`)}><input type="date" required className="input" dir="ltr" value={f.done_date} onChange={(e) => set('done_date', e.target.value)} /></Field>
          : <Field label={t('fin.dueDate')}><input type="date" className="input" dir="ltr" value={f.due_date} onChange={(e) => set('due_date', e.target.value)} /></Field>}
        <Field label={t('fin.account')} hint={t('fin.accountHint')}><select className="input" value={f.account_id} onChange={(e) => set('account_id', e.target.value)}>
          <option value="">—</option>{accounts.data?.filter((a) => a.is_active || a.id === f.account_id).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
        <Field label={t('fin.description')}><input className="input" value={f.description} onChange={(e) => set('description', e.target.value)} /></Field>
        {kind === 'income'
          ? <Field label={t('fin.platform')}><select className="input" value={f.platform_id} onChange={(e) => set('platform_id', e.target.value)}><option value="">—</option>{platforms.data?.map((x) => <option key={x.id} value={x.id}>{localized(x, lang)}</option>)}</select></Field>
          : <Field label={t('fin.vendor')}><input className="input" value={f.vendor} onChange={(e) => set('vendor', e.target.value)} /></Field>}
        <Field label={t('fin.city')}><select className="input" value={f.city_id} onChange={(e) => set('city_id', e.target.value)}><option value="">—</option>{cities.data?.map((x) => <option key={x.id} value={x.id}>{localized(x, lang)}</option>)}</select></Field>
        {kind === 'expenses' && <Field label={t('fin.department')}><input className="input" value={f.department} onChange={(e) => set('department', e.target.value)} /></Field>}
        <Field label={t('fin.reference')}><input className="input" dir="auto" value={f.reference} onChange={(e) => set('reference', e.target.value)} /></Field>
        <Field label={t(kind === 'income' ? 'fin.attachIncome' : 'fin.attachExpense')} hint={rec?.attachment_path ? t('fin.attachReplace') : undefined}>
          <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" className="input pt-1.5" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        {kind === 'expenses' && (
          <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-brand-600" checked={f.is_recurring} onChange={(e) => set('is_recurring', e.target.checked)} />{t('fin.expenses.recurring')}</label>
            {f.is_recurring && <select className="input w-40" value={f.recur_every} onChange={(e) => set('recur_every', e.target.value)}>
              {(['monthly', 'quarterly', 'yearly'] as const).map((x) => <option key={x} value={x}>{t(`fin.every.${x}`)}</option>)}</select>}
          </div>
        )}
      </form>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
    </Modal>
  );
}

function CategoriesModal({ kind, list, onClose }: { kind: 'income' | 'expense'; list: Category[]; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [ar, setAr] = useState('');
  const [en, setEn] = useState('');
  const [error, setError] = useState<string | null>(null);
  const done = () => qc.invalidateQueries({ queryKey: ['finance-categories'] });
  const add = async () => {
    setError(null);
    if (!ar.trim() || !en.trim()) return setError(t('fin.catBoth'));
    const { error: e } = await supabase.from('finance_categories').insert({ kind, name_ar: ar.trim(), name_en: en.trim(), sort_order: 50 });
    if (e) setError(e.message); else { setAr(''); setEn(''); await done(); }
  };
  const toggle = async (x: Category) => { const { error: e } = await supabase.from('finance_categories').update({ is_active: !x.is_active }).eq('id', x.id); if (e) setError(e.message); else await done(); };
  const rename = async (x: Category, field: 'name_ar' | 'name_en', v: string) => { if (!v.trim() || v === x[field]) return; const { error: e } = await supabase.from('finance_categories').update({ [field]: v.trim() }).eq('id', x.id); if (e) setError(e.message); else await done(); };
  return (
    <Modal open onClose={onClose} title={t('fin.categories')} footer={<Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>}>
      <p className="text-sm text-ink-2 mb-3">{t('fin.catHint')}</p>
      <div className="space-y-2 mb-4">
        {list.map((x) => (
          <div key={x.id} className={clsx('flex items-center gap-2', !x.is_active && 'opacity-50')}>
            <input className="input h-9" defaultValue={x.name_ar} onBlur={(e) => void rename(x, 'name_ar', e.target.value)} />
            <input className="input h-9" dir="ltr" defaultValue={x.name_en} onBlur={(e) => void rename(x, 'name_en', e.target.value)} />
            <Button size="sm" variant="ghost" onClick={() => void toggle(x)}>{x.is_active ? t('fin.hide') : t('fin.show')}</Button>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 border-t border-line pt-3">
        <input className="input h-9" placeholder={t('fin.nameAr')} value={ar} onChange={(e) => setAr(e.target.value)} />
        <input className="input h-9" dir="ltr" placeholder={t('fin.nameEn')} value={en} onChange={(e) => setEn(e.target.value)} />
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => void add()}>{t('fin.addCat')}</Button>
      </div>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
    </Modal>
  );
}
