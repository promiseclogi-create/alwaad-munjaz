import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Download, Pencil, Search } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { localized } from '../../i18n';
import { downloadText } from '../../lib/files';
import { toCsv } from '../../lib/riderImport';
import { Alert, Badge, Button, EmptyState, Field, Modal, PageHeader, Spinner } from '../../components/ui';

interface Rider {
  id: string; rider_code: string; full_name: string; full_name_ar: string | null; nationality: string | null;
  national_id: string | null; phone: string | null; employment_status: string; city_id: string | null; platform_id: string | null;
  needs_review: boolean; review_notes: string | null; joining_date: string | null;
}
interface Ref { id: string; name_ar: string; name_en: string }
interface Bank { rider_id: string; bank_name: string | null; iban: string | null }

const STATUSES = ['active', 'inactive', 'suspended', 'terminated', 'pending_review'];

export default function Riders() {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const lang = i18n.language;
  const [q, setQ] = useState('');
  const [city, setCity] = useState('');
  const [status, setStatus] = useState('');
  const [reviewOnly, setReviewOnly] = useState(false);
  const [editing, setEditing] = useState<Rider | null>(null);

  const riders = useQuery({
    queryKey: ['riders'],
    queryFn: async () => {
      const { data, error } = await supabase.from('riders')
        .select('id,rider_code,full_name,full_name_ar,nationality,national_id,phone,employment_status,city_id,platform_id,needs_review,review_notes,joining_date')
        .order('rider_code');
      if (error) throw error;
      return data as Rider[];
    },
  });
  const cities = useQuery({ queryKey: ['cities-all'], queryFn: async () => (await supabase.from('cities').select('id,name_ar,name_en').order('name_en')).data as Ref[] });
  const platforms = useQuery({ queryKey: ['platforms-all'], queryFn: async () => (await supabase.from('delivery_platforms').select('id,name_ar,name_en').order('name_en')).data as Ref[] });
  const banks = useQuery({ queryKey: ['rider-banks'], queryFn: async () => (await supabase.from('rider_bank_accounts').select('rider_id,bank_name,iban')).data as Bank[] ?? [] });

  const refName = (list: Ref[] | undefined, id: string | null) => { const r = list?.find((x) => x.id === id); return r ? localized(r, lang) : null; };
  const bankOf = (id: string) => banks.data?.find((b) => b.rider_id === id);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (riders.data ?? []).filter((r) =>
      (!city || (city === '__none' ? !r.city_id : r.city_id === city)) &&
      (!status || r.employment_status === status) &&
      (!reviewOnly || r.needs_review) &&
      (!needle || [r.rider_code, r.full_name, r.full_name_ar, r.national_id, r.phone].some((v) => v?.toLowerCase().includes(needle))));
  }, [riders.data, q, city, status, reviewOnly]);

  const exportCsv = () => {
    downloadText(`riders-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(
      ['Rider ID', 'English Name', 'Arabic Name', 'City', 'Platform', 'Status', 'Iqama', 'Phone', 'Bank', 'IBAN'],
      rows.map((r) => [r.rider_code, r.full_name, r.full_name_ar, refName(cities.data, r.city_id), refName(platforms.data, r.platform_id), r.employment_status, r.national_id, r.phone, bankOf(r.id)?.bank_name ?? null, bankOf(r.id)?.iban ?? null])));
    void supabase.rpc('log_export', { p_module: 'riders', p_details: { count: rows.length } });
  };

  const counts = { total: riders.data?.length ?? 0, noCity: riders.data?.filter((r) => !r.city_id).length ?? 0, review: riders.data?.filter((r) => r.needs_review).length ?? 0 };

  return (
    <>
      <PageHeader title={t('nav.riders')} subtitle={t('riders.subtitle', { count: counts.total })}
        actions={can('riders', 'export') && <Button variant="secondary" icon={<Download className="size-4" />} onClick={exportCsv}>CSV</Button>} />
      {(counts.noCity > 0 || counts.review > 0) && (
        <div className="mb-4"><Alert tone="warning">
          <span className="inline-flex gap-2"><AlertTriangle className="size-4 shrink-0 mt-0.5" />
            {t('riders.attention', { noCity: counts.noCity, review: counts.review })}</span>
        </Alert></div>
      )}
      <div className="card">
        <div className="flex flex-wrap gap-3 p-4 border-b border-line">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="size-4 absolute top-3 start-3 text-ink-3" />
            <input className="input ps-9" placeholder={t('riders.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="input w-auto" value={city} onChange={(e) => setCity(e.target.value)}>
            <option value="">{t('dash.allCities')}</option>
            {cities.data?.map((c) => <option key={c.id} value={c.id}>{localized(c, lang)}</option>)}
            <option value="__none">{t('dash.noCity')}</option>
          </select>
          <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t('common.all')}</option>
            {STATUSES.map((s) => <option key={s} value={s}>{t(`riders.status.${s}`)}</option>)}
          </select>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-brand-600" checked={reviewOnly} onChange={(e) => setReviewOnly(e.target.checked)} />{t('riders.needsReview')}</label>
        </div>
        {riders.isLoading ? <div className="p-10 flex justify-center"><Spinner /></div> : riders.error ? <div className="p-4"><Alert>{t('common.error')}</Alert></div> : !rows.length ? <EmptyState title={t('common.noResults')} /> : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr>
                <th className="th">{t('dash.table.riderId')}</th><th className="th">{t('dash.table.name')}</th><th className="th">{t('dash.city')}</th>
                <th className="th">{t('riders.platform')}</th><th className="th">{t('common.status')}</th><th className="th">{t('riders.bank')}</th><th className="th" />
              </tr></thead>
              <tbody>
                {rows.map((r) => {
                  const b = bankOf(r.id);
                  return (
                    <tr key={r.id} className="hover:bg-surface-muted/40">
                      <td className="td tabular-nums" dir="ltr">{r.rider_code}</td>
                      <td className="td">
                        <div className="font-medium">{lang === 'ar' ? (r.full_name_ar || r.full_name) : r.full_name}</div>
                        <div className="text-xs text-ink-2">{lang === 'ar' ? r.full_name : r.full_name_ar}</div>
                      </td>
                      <td className="td">{refName(cities.data, r.city_id) ?? <Badge tone="warning">{t('dash.noCity')}</Badge>}</td>
                      <td className="td">{refName(platforms.data, r.platform_id) ?? '—'}</td>
                      <td className="td"><div className="flex flex-wrap gap-1">
                        <Badge tone={r.employment_status === 'active' ? 'success' : r.employment_status === 'pending_review' ? 'warning' : 'neutral'}>{t(`riders.status.${r.employment_status}`)}</Badge>
                        {r.needs_review && <Badge tone="warning">{t('riders.needsReview')}</Badge>}
                      </div></td>
                      <td className="td text-xs">{b?.iban ? <span dir="ltr">{b.bank_name ?? '—'} · {b.iban.slice(0, 4)}…{b.iban.slice(-4)}</span> : <span className="text-ink-3">—</span>}</td>
                      <td className="td text-end">{can('riders', 'edit') && <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing(r)}>{t('common.edit')}</Button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {editing && <EditRiderModal rider={editing} bank={bankOf(editing.id)} cities={cities.data ?? []} platforms={platforms.data ?? []} onClose={() => setEditing(null)} />}
    </>
  );
}

function EditRiderModal({ rider, bank, cities, platforms, onClose }: { rider: Rider; bank?: Bank; cities: Ref[]; platforms: Ref[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [f, setF] = useState({
    full_name: rider.full_name, full_name_ar: rider.full_name_ar ?? '', phone: rider.phone ?? '', nationality: rider.nationality ?? '',
    national_id: rider.national_id ?? '', city_id: rider.city_id ?? '', platform_id: rider.platform_id ?? '', employment_status: rider.employment_status,
    needs_review: rider.needs_review, review_notes: rider.review_notes ?? '',
    bank_name: bank?.bank_name ?? '', iban: bank?.iban ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  const save = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    const iban = f.iban.replace(/\s+/g, '').toUpperCase();
    if (iban && !/^SA\d{22}$/.test(iban)) return setError(t('riders.ibanInvalid'));
    if (f.national_id && !/^[12]\d{9}$/.test(f.national_id.trim())) return setError(t('riders.iqamaInvalid'));
    setBusy(true);
    try {
      const { error: e1 } = await supabase.from('riders').update({
        full_name: f.full_name.trim(), full_name_ar: f.full_name_ar.trim() || null, phone: f.phone.trim() || null, nationality: f.nationality.trim() || null,
        national_id: f.national_id.trim() || null, city_id: f.city_id || null, platform_id: f.platform_id || null,
        employment_status: f.employment_status, needs_review: f.needs_review, review_notes: f.review_notes.trim() || null,
      }).eq('id', rider.id);
      if (e1) throw new Error(e1.code === '23505' ? t('riders.iqamaDuplicate') : e1.message);
      if (iban || f.bank_name.trim() || bank) {
        const { error: e2 } = await supabase.from('rider_bank_accounts').upsert({ rider_id: rider.id, bank_name: f.bank_name.trim() || null, iban: iban || null });
        if (e2) throw e2;
      }
      await Promise.all([qc.invalidateQueries({ queryKey: ['riders'] }), qc.invalidateQueries({ queryKey: ['rider-banks'] }), qc.invalidateQueries({ queryKey: ['riders-lite'] })]);
      onClose();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <Modal open wide onClose={onClose} title={`${t('common.edit')}: ${rider.rider_code}`}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form="edit-rider" loading={busy}>{t('common.save')}</Button></>}>
      <form id="edit-rider" onSubmit={save} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label={t('import.fields.full_name')}><input className="input" dir="ltr" required value={f.full_name} onChange={set('full_name')} /></Field>
        <Field label={t('import.fields.full_name_ar')}><input className="input" dir="rtl" value={f.full_name_ar} onChange={set('full_name_ar')} /></Field>
        <Field label={t('import.fields.national_id')}><input className="input" dir="ltr" value={f.national_id} onChange={set('national_id')} /></Field>
        <Field label={t('dash.city')}>
          <select className="input" value={f.city_id} onChange={set('city_id')}>
            <option value="">{t('dash.noCity')}</option>
            {cities.map((c) => <option key={c.id} value={c.id}>{localized(c, i18n.language)}</option>)}
          </select>
        </Field>
        <Field label={t('riders.platform')}>
          <select className="input" value={f.platform_id} onChange={set('platform_id')}>
            <option value="">—</option>
            {platforms.map((p) => <option key={p.id} value={p.id}>{localized(p, i18n.language)}</option>)}
          </select>
        </Field>
        <Field label={t('common.status')}>
          <select className="input" value={f.employment_status} onChange={set('employment_status')}>
            {STATUSES.map((s) => <option key={s} value={s}>{t(`riders.status.${s}`)}</option>)}
          </select>
        </Field>
        <Field label={t('import.fields.phone')}><input className="input" dir="ltr" value={f.phone} onChange={set('phone')} /></Field>
        <Field label={t('import.fields.nationality')}><input className="input" value={f.nationality} onChange={set('nationality')} /></Field>
        <div />
        <Field label={t('import.fields.bank_name')}><input className="input" value={f.bank_name} onChange={set('bank_name')} /></Field>
        <div className="sm:col-span-2"><Field label="IBAN"><input className="input font-mono" dir="ltr" placeholder="SA…" value={f.iban} onChange={set('iban')} /></Field></div>
        <label className="flex items-center gap-2 text-sm sm:col-span-1">
          <input type="checkbox" className="size-4 accent-brand-600" checked={f.needs_review} onChange={(e) => setF((x) => ({ ...x, needs_review: e.target.checked }))} />{t('riders.needsReview')}
        </label>
        <div className="sm:col-span-2"><Field label={t('riders.reviewNotes')}><input className="input" value={f.review_notes} onChange={set('review_notes')} /></Field></div>
        {error && <div className="sm:col-span-3"><Alert>{error}</Alert></div>}
      </form>
    </Modal>
  );
}
