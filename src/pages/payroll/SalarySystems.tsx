import { Fragment, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, Search } from 'lucide-react';
import clsx from 'clsx';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { localized } from '../../i18n';
import { iso } from '../../lib/dateRange';
import { Alert, Badge, EmptyState, Spinner } from '../../components/ui';
import { money, type Assignment, type RiderLite, type SalaryBand, type SalarySystem } from './types';

const TODAY = iso(new Date());
const firstOfMonth = () => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth(), 1)); };

export default function SalarySystems() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { can } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fromMonth, setFromMonth] = useState(() => firstOfMonth().slice(0, 7));
  const [history, setHistory] = useState<string | null>(null);

  const systems = useQuery({ queryKey: ['salary-systems'], queryFn: async () => {
    const { data, error } = await supabase.from('salary_systems').select('*').order('name_en'); if (error) throw error; return data as SalarySystem[];
  } });
  const bands = useQuery({ queryKey: ['salary-bands'], queryFn: async () => {
    const { data, error } = await supabase.from('salary_bands').select('*').order('sort_order'); if (error) throw error; return data as SalaryBand[];
  } });
  const riders = useQuery({ queryKey: ['riders-lite'], queryFn: async () => {
    const { data, error } = await supabase.from('riders').select('id,rider_code,full_name,full_name_ar,city_id,employment_status').order('rider_code'); if (error) throw error; return data as RiderLite[];
  } });
  const assignments = useQuery({ queryKey: ['salary-assignments'], queryFn: async () => {
    const { data, error } = await supabase.from('rider_salary_assignments').select('*').order('effective_from', { ascending: false }); if (error) throw error; return data as Assignment[];
  } });

  const current = (riderId: string) => assignments.data?.find((a) => a.rider_id === riderId && a.effective_from <= TODAY && (!a.effective_to || a.effective_to >= TODAY))
    ?? assignments.data?.find((a) => a.rider_id === riderId && a.effective_from > TODAY);
  const sysName = (id: string | undefined) => { const s = systems.data?.find((x) => x.id === id); return s ? localized(s, lang) : null; };
  const canEdit = can('payroll', 'create') && can('payroll', 'edit');

  // change a rider's system from the first day of the chosen month; earlier months keep their system
  const assign = async (riderId: string, systemId: string) => {
    setError(null);
    const from = `${fromMonth}-01`;
    const mine = (assignments.data ?? []).filter((a) => a.rider_id === riderId);
    const covering = mine.find((a) => a.effective_from < from && (!a.effective_to || a.effective_to >= from));
    if (covering?.system_id === systemId && !mine.some((a) => a.effective_from >= from)) return;
    try {
      const later = mine.filter((a) => a.effective_from >= from).map((a) => a.id);
      if (later.length) { const { error: e } = await supabase.from('rider_salary_assignments').delete().in('id', later); if (e) throw e; }
      if (covering) {
        const end = new Date(from + 'T00:00:00'); end.setDate(end.getDate() - 1);
        const { error: e } = await supabase.from('rider_salary_assignments').update({ effective_to: iso(end) }).eq('id', covering.id); if (e) throw e;
      }
      if (systemId && covering?.system_id !== systemId) {
        const { error: e } = await supabase.from('rider_salary_assignments').insert({ rider_id: riderId, system_id: systemId, effective_from: from }); if (e) throw e;
      } else if (systemId && covering) {
        // same system as before: just reopen it
        const { error: e } = await supabase.from('rider_salary_assignments').update({ effective_to: null }).eq('id', covering.id); if (e) throw e;
      }
      await qc.invalidateQueries({ queryKey: ['salary-assignments'] });
      // payroll months that are not approved yet are recalculated with the new system
      if (can('payroll', 'create')) {
        const { data: open } = await supabase.from('payroll_periods').select('id').in('status', ['draft', 'calculated']);
        for (const p of (open ?? []) as { id: string }[]) { const { error: e } = await supabase.rpc('calculate_payroll', { p_period: p.id }); if (e) throw e; }
        await Promise.all([qc.invalidateQueries({ queryKey: ['payroll-lines'] }), qc.invalidateQueries({ queryKey: ['payroll-periods'] }), qc.invalidateQueries({ queryKey: ['payroll-totals'] })]);
      }
    } catch (e) { setError((e as Error).message); }
  };
  const systemAt = (riderId: string) => {
    const from = `${fromMonth}-01`;
    return assignments.data?.find((a) => a.rider_id === riderId && a.effective_from <= from && (!a.effective_to || a.effective_to >= from))
      ?? assignments.data?.find((a) => a.rider_id === riderId && a.effective_from.slice(0, 7) === fromMonth);
  };

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (riders.data ?? []).filter((r) => r.employment_status !== 'terminated' && (!needle || r.rider_code.includes(needle) || r.full_name.toLowerCase().includes(needle) || (r.full_name_ar ?? '').includes(needle)));
  }, [riders.data, q]);
  const countBy = (sid: string) => (riders.data ?? []).filter((r) => current(r.id)?.system_id === sid).length;
  const unassigned = (riders.data ?? []).filter((r) => r.employment_status === 'active' && !current(r.id)).length;

  if (systems.isLoading || bands.isLoading) return <div className="card p-10 flex justify-center"><Spinner /></div>;
  if (systems.error) return <Alert>{t('common.error')}</Alert>;

  return (
    <>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {!systems.data?.length ? (
        <div className="card mb-6"><EmptyState title={t('payroll.sys.empty')} body={t('payroll.sys.emptyBody')} /></div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4 mb-6">
          {systems.data.map((s) => {
            const bs = bands.data?.filter((b) => b.system_id === s.id) ?? [];
            return (
              <button key={s.id} type="button" onClick={() => setOpen(open === s.id ? null : s.id)}
                className={clsx('card p-4 text-start hover:border-brand-300', open === s.id && 'border-brand-500 ring-2 ring-brand-100')}>
                <div className="font-semibold">{localized(s, lang)}</div>
                <div className="text-xs text-ink-2 mt-1">{s.uses_distance ? t('payroll.sys.byDistance', { count: bs.length }) : t('payroll.sys.byOrders')}</div>
                {!!s.exempt_categories?.length && <div className="text-xs text-success mt-1">{t('payroll.sys.exempt', { cats: s.exempt_categories.map((c) => t(`payroll.cat.${c}`, { defaultValue: c })).join(lang === 'ar' ? '، ' : ', ') })}</div>}
                <div className="flex flex-wrap gap-1 mt-2">
                  <Badge tone="neutral">{t('payroll.sys.riders', { count: countBy(s.id) })}</Badge>
                  {s.notes && <Badge tone="warning">{t('payroll.sys.toConfirm')}</Badge>}
                </div>
              </button>
            );
          })}
        </div>
      )}
      {open && <SystemDetail system={systems.data!.find((s) => s.id === open)!} bands={bands.data!.filter((b) => b.system_id === open)} />}

      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-line">
          <div>
            <h3 className="font-semibold text-sm">{t('payroll.sys.assignTitle')}</h3>
            <p className="text-xs text-ink-2">{t('payroll.sys.assignHint')}</p>
          </div>
          <label className="flex items-center gap-2 text-sm">{t('payroll.sys.applyFrom')}
            <input type="month" className="input w-44" dir="ltr" value={fromMonth} onChange={(e) => e.target.value && setFromMonth(e.target.value)} />
          </label>
          <div className="relative">
            <Search className="size-4 absolute top-3 start-3 text-ink-3" />
            <input className="input ps-9 w-60" placeholder={t('dash.table.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {unassigned > 0 && <div className="p-4 pb-0"><Alert tone="warning">{t('payroll.sys.unassigned', { count: unassigned })}</Alert></div>}
        <div className="overflow-x-auto max-h-[560px]">
          <table className="w-full">
            <thead className="sticky top-0"><tr>
              <th className="th">{t('dash.table.riderId')}</th><th className="th">{t('dash.table.name')}</th><th className="th">{t('payroll.sys.systemFrom', { month: fromMonth })}</th><th className="th">{t('payroll.sys.since')}</th><th className="th" />
            </tr></thead>
            <tbody>
              {rows.map((r) => {
                const a = systemAt(r.id);
                const hist = (assignments.data ?? []).filter((x) => x.rider_id === r.id);
                return (
                  <Fragment key={r.id}>
                  <tr>
                    <td className="td tabular-nums" dir="ltr">{r.rider_code}</td>
                    <td className="td">{lang === 'ar' ? (r.full_name_ar || r.full_name) : r.full_name}</td>
                    <td className="td">
                      {canEdit ? (
                        <select className={clsx('input w-56', !a && 'border-warning')} value={a?.system_id ?? ''} onChange={(e) => void assign(r.id, e.target.value)}>
                          <option value="">{t('payroll.sys.none')}</option>
                          {systems.data?.filter((s) => s.is_active || s.id === a?.system_id).map((s) => <option key={s.id} value={s.id}>{localized(s, lang)}</option>)}
                        </select>
                      ) : (sysName(a?.system_id) ?? <Badge tone="warning">{t('payroll.sys.none')}</Badge>)}
                    </td>
                    <td className="td tabular-nums text-sm text-ink-2" dir="ltr">{a?.effective_from ?? '—'}</td>
                    <td className="td text-end">{hist.length > 0 && <button type="button" className="text-xs text-brand-700 underline" onClick={() => setHistory(history === r.id ? null : r.id)}>{t('payroll.sys.history', { count: hist.length })}</button>}</td>
                  </tr>
                  {history === r.id && (
                    <tr><td colSpan={5} className="td bg-surface-muted/40">
                      <ul className="text-sm space-y-1">
                        {hist.map((h) => <li key={h.id}><b>{sysName(h.system_id)}</b> · <bdi dir="ltr">{h.effective_from} → {h.effective_to ?? t('payroll.sys.now')}</bdi></li>)}
                      </ul>
                    </td></tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function SystemDetail({ system, bands }: { system: SalarySystem; bands: SalaryBand[] }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [orders, setOrders] = useState('');
  const [km, setKm] = useState('');
  const rows = useQuery({
    queryKey: ['salary-rows', system.id],
    queryFn: async () => {
      const out: { band_id: string; orders: number; amount: number }[] = [];
      for (const b of bands) {
        for (let page = 0; ; page++) {
          const { data, error } = await supabase.from('salary_table_rows').select('band_id,orders,amount').eq('band_id', b.id).order('orders').range(page * 1000, page * 1000 + 999);
          if (error) throw error;
          out.push(...data.map((d) => ({ ...d, amount: Number(d.amount) })));
          if (data.length < 1000) break;
        }
      }
      return out;
    },
  });
  const calc = useQuery({
    queryKey: ['salary-calc', system.id, orders, km],
    enabled: !!orders && Number(orders) > 0 && (!system.uses_distance || km !== ''),
    queryFn: async () => {
      const { data: band, error: e1 } = await supabase.rpc('salary_band_for', { p_system: system.id, p_km: system.uses_distance ? Number(km) : null });
      if (e1) throw e1;
      if (!band) return { band: null, amount: null };
      const { data: amount, error: e2 } = await supabase.rpc('salary_amount', { p_band: band, p_orders: Math.floor(Number(orders)) });
      if (e2) throw e2;
      return { band: band as string, amount: amount as number | null };
    },
  });
  // summary of each band: runs where amount = orders x rate, or where it grows by a fixed step
  const steps = (bandId: string) => {
    const rs = (rows.data ?? []).filter((r) => r.band_id === bandId);
    const out: { from: number; to: number; last: number; rate?: number; start?: number; step?: number }[] = [];
    const eq = (x: number, y: number) => Math.abs(x - y) < 1e-6;
    let i = 0;
    while (i < rs.length) {
      const rate = rs[i].amount / rs[i].orders;
      let j = i;
      while (j + 1 < rs.length && eq(rs[j + 1].amount / rs[j + 1].orders, rate)) j++;
      if (j > i) { out.push({ from: rs[i].orders, to: rs[j].orders, last: rs[j].amount, rate }); i = j + 1; continue; }
      if (i + 1 < rs.length) {
        const step = rs[i + 1].amount - rs[i].amount; j = i + 1;
        while (j + 1 < rs.length && eq(rs[j + 1].amount - rs[j].amount, step)) j++;
        out.push({ from: rs[i].orders, to: rs[j].orders, last: rs[j].amount, start: rs[i].amount, step }); i = j + 1; continue;
      }
      out.push({ from: rs[i].orders, to: rs[i].orders, last: rs[i].amount, start: rs[i].amount, step: 0 }); i++;
    }
    return out;
  };
  const bandLabel = (id: string | null | undefined) => { const b = bands.find((x) => x.id === id); return b ? localized(b, lang) : '—'; };

  return (
    <div className="card p-5 mb-6">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
        <div>
          <h3 className="font-semibold">{localized(system, lang)}</h3>
          <p className="text-xs text-ink-2">{t('payroll.sys.source')}: {system.source_file ?? '—'} · {t(`payroll.sys.overflow.${system.overflow_rule}`)}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2 rounded-lg bg-surface-muted/60 p-3">
          <Calculator className="size-5 text-brand-600 mb-2" />
          <label className="block"><span className="label">{t('payroll.orders')}</span><input className="input w-28" type="number" min={1} dir="ltr" value={orders} onChange={(e) => setOrders(e.target.value)} /></label>
          {system.uses_distance && <label className="block"><span className="label">{t('payroll.avgKm')}</span><input className="input w-28" type="number" step="0.01" min={0} dir="ltr" value={km} onChange={(e) => setKm(e.target.value)} /></label>}
          <div className="min-w-[140px] pb-2">
            <div className="text-xs text-ink-2">{calc.data?.band ? bandLabel(calc.data.band) : t('payroll.amount')}</div>
            <div className="text-xl font-semibold tabular-nums" dir="ltr">{calc.data ? money(calc.data.amount) : '—'} <span className="text-xs text-ink-2">SAR</span></div>
          </div>
        </div>
      </div>
      {system.notes && <div className="mb-4"><Alert tone="warning">{system.notes}</Alert></div>}
      {rows.isLoading ? <Spinner /> : (
        <div className={clsx('grid gap-4', bands.length > 1 && 'lg:grid-cols-3')}>
          {bands.map((b) => (
            <div key={b.id} className="rounded-lg border border-line">
              <div className="px-4 py-2 border-b border-line font-medium text-sm">{localized(b, lang)}</div>
              <table className="w-full text-sm">
                <thead><tr><th className="th">{t('payroll.sys.ordersRange')}</th><th className="th">{t('payroll.sys.rule')}</th><th className="th">{t('payroll.sys.endAmount')}</th></tr></thead>
                <tbody>
                  {steps(b.id).map((st) => (
                    <tr key={st.from}>
                      <td className="td tabular-nums" dir="ltr">{st.from === st.to ? st.from : `${st.from}–${st.to}`}</td>
                      <td className="td text-xs">{st.rate !== undefined ? t('payroll.sys.flatRate', { rate: +st.rate.toFixed(2) }) : t('payroll.sys.stepRate', { start: money(st.start), step: +(st.step ?? 0).toFixed(2) })}</td>
                      <td className="td tabular-nums">{money(st.last)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
