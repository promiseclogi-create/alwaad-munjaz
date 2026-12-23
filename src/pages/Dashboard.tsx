import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import {
  Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart,
  Tooltip, XAxis, YAxis, ZAxis,
} from 'recharts';
import { ArrowDownUp, Clock, Download, Gauge, Info, Package, Search, Users, X } from 'lucide-react';
import RiderView from './dashboard/RiderView';
import { ChartCard, Kpi } from './dashboard/shared';
import { AXIS, GRID, SERIES, fmt1, fmtInt, n, ratio, type RiderRow } from './dashboard/format';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { localized } from '../i18n';
import { PRESETS, eachDay, presetRange, type Preset } from '../lib/dateRange';
import { downloadText } from '../lib/files';
import { toCsv } from '../lib/riderImport';
import { Alert, EmptyState, PageHeader, Spinner } from '../components/ui';

interface RiderPerf {
  rider_id: string; rider_code: string; full_name: string; full_name_ar: string | null;
  city_id: string | null; city_ar: string | null; city_en: string | null;
  days_worked: number; orders_completed: number; orders_cancelled: number; working_hours: number; actual_hours: number;
}
interface DailyPerf { work_date: string; active_riders: number; orders_completed: number; orders_cancelled: number; working_hours: number; actual_hours: number }
interface City { id: string; name_ar: string; name_en: string }

type SortKey = 'rider_code' | 'city' | 'days' | 'orders' | 'hours' | 'oph' | 'opd';

export default function Dashboard() {
  const { t, i18n } = useTranslation();
  const { profile, can } = useAuth();
  const lang = i18n.language;
  const [preset, setPreset] = useState<Preset>('this_month');
  const [custom, setCustom] = useState(() => presetRange('this_month'));
  const range = preset === 'custom' ? custom : presetRange(preset);
  const [cityId, setCityId] = useState('');
  const [riderText, setRiderText] = useState('');
  const [riderId, setRiderId] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'orders', dir: -1 });

  const cities = useQuery({
    queryKey: ['cities'],
    queryFn: async () => {
      const { data, error } = await supabase.from('cities').select('id,name_ar,name_en').eq('is_active', true).order('name_en');
      if (error) throw error;
      return data as City[];
    },
  });
  const riders = useQuery({
    queryKey: ['riders-lite'],
    queryFn: async () => {
      const { data, error } = await supabase.from('riders').select('id,rider_code,full_name,full_name_ar,city_id,employment_status');
      if (error) throw error;
      return data as RiderRow[];
    },
  });
  const args = { p_from: range.from, p_to: range.to, p_city: cityId || null };
  const byRider = useQuery({
    queryKey: ['perf', 'rider', args],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('performance_by_rider', args);
      if (error) throw error;
      return (data as RiderPerf[]).map((r) => ({ ...r, days_worked: n(r.days_worked), orders_completed: n(r.orders_completed), orders_cancelled: n(r.orders_cancelled), working_hours: n(r.working_hours), actual_hours: n(r.actual_hours) }));
    },
  });
  const daily = useQuery({
    queryKey: ['perf', 'daily', args],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('performance_daily', args);
      if (error) throw error;
      return (data as DailyPerf[]).map((d) => ({ ...d, active_riders: n(d.active_riders), orders_completed: n(d.orders_completed), orders_cancelled: n(d.orders_cancelled), working_hours: n(d.working_hours), actual_hours: n(d.actual_hours) }));
    },
  });

  const cityName = (id: string | null) => {
    const c = cities.data?.find((x) => x.id === id);
    return c ? localized(c, lang) : t('dash.noCity');
  };

  // merge: every rider in scope, including those with no records in the period
  const table = useMemo(() => {
    const perf = new Map<string, { days: number; orders: number; cancelled: number; hours: number; city: string | null }>();
    (byRider.data ?? []).forEach((r) => {
      const p = perf.get(r.rider_id) ?? { days: 0, orders: 0, cancelled: 0, hours: 0, city: r.city_id };
      p.days += r.days_worked; p.orders += r.orders_completed; p.cancelled += r.orders_cancelled; p.hours += r.actual_hours || r.working_hours;
      perf.set(r.rider_id, p);
    });
    const scope = (riders.data ?? []).filter((r) => perf.has(r.id) || ((!cityId || r.city_id === cityId) && r.employment_status === 'active'));
    return scope.map((r) => {
      const p = perf.get(r.id);
      return {
        id: r.id, rider_code: r.rider_code, name: lang === 'ar' ? (r.full_name_ar || r.full_name) : r.full_name,
        city: cityName(p?.city ?? r.city_id), days: p?.days ?? 0, orders: p?.orders ?? 0, cancelled: p?.cancelled ?? 0, hours: p?.hours ?? 0,
        oph: ratio(p?.orders ?? 0, p?.hours ?? 0), opd: ratio(p?.orders ?? 0, p?.days ?? 0),
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byRider.data, riders.data, cities.data, cityId, lang]);

  const totals = useMemo(() => {
    const d = daily.data ?? [];
    const orders = d.reduce((a, x) => a + x.orders_completed, 0);
    const cancelled = d.reduce((a, x) => a + x.orders_cancelled, 0);
    const actual = d.reduce((a, x) => a + x.actual_hours, 0);
    const scheduled = d.reduce((a, x) => a + x.working_hours, 0);
    const hours = actual || scheduled;
    const active = table.filter((r) => r.days > 0).length;
    // averages divide by rider-days: each day counts only the riders who actually worked that day
    const riderDays = d.reduce((a, x) => a + x.active_riders, 0);
    return { orders, cancelled, hours, actual, scheduled, active, riderDays, inScope: table.length, days: d.length };
  }, [daily.data, table]);

  const dailySeries = useMemo(() => {
    const map = new Map((daily.data ?? []).map((d) => [d.work_date, d]));
    const days = eachDay(range.from, range.to);
    if (days.length > 400) return [];
    return days.map((day) => {
      const d = map.get(day);
      return { day: day.slice(5), orders: d?.orders_completed ?? 0, hours: Math.round((d?.actual_hours || d?.working_hours || 0) * 10) / 10, riders: d?.active_riders ?? 0, avg: d?.active_riders ? Math.round((d.orders_completed / d.active_riders) * 10) / 10 : 0 };
    });
  }, [daily.data, range.from, range.to]);

  const cityStats = useMemo(() => {
    const m = new Map<string, { city: string; orders: number; hours: number; riders: number; riderDays: number }>();
    table.filter((r) => r.days > 0).forEach((r) => {
      const c = m.get(r.city) ?? { city: r.city, orders: 0, hours: 0, riders: 0, riderDays: 0 };
      c.orders += r.orders; c.hours += r.hours; c.riders += 1; c.riderDays += r.days; m.set(r.city, c);
    });
    return [...m.values()].map((c) => ({ ...c, oph: Math.round(ratio(c.orders, c.hours) * 100) / 100, opd: ratio(c.orders, c.riderDays) })).sort((a, b) => b.orders - a.orders);
  }, [table]);

  const worked = table.filter((r) => r.days > 0);
  const top10 = [...worked].sort((a, b) => b.orders - a.orders).slice(0, 10).map((r) => ({ label: r.rider_code, name: r.name, orders: r.orders }));
  const avgOph = ratio(totals.orders, totals.hours);
  const scatter = worked.filter((r) => r.hours > 0).map((r) => ({ hours: Math.round(r.hours * 10) / 10, orders: r.orders, code: r.rider_code, name: r.name }));

  const insights = useMemo(() => {
    const out: string[] = [];
    if (!worked.length) return out;
    const best = [...worked].sort((a, b) => b.orders - a.orders)[0];
    out.push(t('dash.insight.topRider', { code: best.rider_code, name: best.name, orders: fmtInt(best.orders) }));
    const withHours = worked.filter((r) => r.hours > 0);
    if (withHours.length) {
      const bestOph = [...withHours].sort((a, b) => b.oph - a.oph)[0];
      out.push(t('dash.insight.bestOph', { code: bestOph.rider_code, oph: fmt1(bestOph.oph) }));
      const below = withHours.filter((r) => r.oph < avgOph * 0.7).length;
      if (below) out.push(t('dash.insight.below', { count: below, pct: 70, avg: fmt1(avgOph) }));
    }
    if (cityStats.length > 1 && cityStats.some((c) => c.hours > 0)) {
      const bc = [...cityStats].filter((c) => c.hours > 0).sort((a, b) => b.oph - a.oph)[0];
      out.push(t('dash.insight.bestCity', { city: bc.city, oph: fmt1(bc.oph) }));
    }
    const idle = table.length - worked.length;
    if (idle > 0) out.push(t('dash.insight.idle', { count: idle }));
    if (totals.cancelled > 0) out.push(t('dash.insight.cancel', { pct: fmt1(ratio(totals.cancelled, totals.orders + totals.cancelled) * 100) }));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worked, table, cityStats, totals, avgOph, lang]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = table.filter((r) => !needle || r.rider_code.includes(needle) || r.name.toLowerCase().includes(needle));
    const val = (r: (typeof table)[number]) => (sort.key === 'city' ? r.city : sort.key === 'rider_code' ? r.rider_code : r[sort.key]);
    return list.sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * sort.dir);
  }, [table, q, sort]);

  const exportCsv = () => {
    downloadText(`rider-performance-${range.from}_${range.to}.csv`, toCsv(
      ['Rider ID', 'Name', 'City', 'Days worked', 'Orders', 'Cancelled', 'Hours', 'Orders per hour', 'Orders per day'],
      rows.map((r) => [r.rider_code, r.name, r.city, String(r.days), String(r.orders), String(r.cancelled), r.hours.toFixed(1), r.oph.toFixed(2), r.opd.toFixed(1)])));
    void supabase.rpc('log_export', { p_module: 'dashboard', p_details: { report: 'rider_performance', ...range, city: cityId || null } });
  };

  const selectedRider = riders.data?.find((r) => r.id === riderId) ?? null;
  const rankOf = (id: string) => {
    const ranked = [...worked].sort((a, b) => b.orders - a.orders);
    const i = ranked.findIndex((r) => r.id === id);
    return { pos: i >= 0 ? i + 1 : null, of: ranked.length };
  };

  const loading = byRider.isLoading || daily.isLoading || riders.isLoading;
  const failed = byRider.error || daily.error;
  const hasData = (daily.data?.length ?? 0) > 0;
  const th = (key: SortKey, label: string) => (
    <th className="th cursor-pointer select-none" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : -1 }))}>
      <span className="inline-flex items-center gap-1">{label}{sort.key === key && <ArrowDownUp className="size-3" />}</span>
    </th>
  );
  const tooltipStyle = { borderRadius: 8, border: `1px solid ${GRID}`, fontSize: 12 };

  return (
    <>
      <PageHeader title={t('dashboard.title')} subtitle={t('dashboard.hello', { name: profile?.full_name || profile?.username || '' })} />

      {/* filters: one row above the charts */}
      <div className="card p-4 mb-6 flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="label">{t('dash.period')}</span>
          <select className="input w-44" value={preset} onChange={(e) => { const p = e.target.value as Preset; if (p === 'custom') setCustom(range); setPreset(p); }}>
            {PRESETS.map((p) => <option key={p} value={p}>{t(`dash.presets.${p}`)}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="label">{t('dash.from')}</span>
          <input type="date" className="input w-40" dir="ltr" value={range.from} max={range.to} onChange={(e) => { setCustom({ ...range, from: e.target.value }); setPreset('custom'); }} />
        </label>
        <label className="block">
          <span className="label">{t('dash.to')}</span>
          <input type="date" className="input w-40" dir="ltr" value={range.to} min={range.from} onChange={(e) => { setCustom({ ...range, to: e.target.value }); setPreset('custom'); }} />
        </label>
        <label className="block">
          <span className="label">{t('dash.city')}</span>
          <select className="input w-44" value={cityId} onChange={(e) => setCityId(e.target.value)}>
            <option value="">{t('dash.allCities')}</option>
            {cities.data?.map((c) => <option key={c.id} value={c.id}>{localized(c, lang)}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="label">{t('dash.rider')}</span>
          <div className="relative">
            <input className="input w-60 pl-8" list="dash-riders" dir="ltr" placeholder={t('dash.riderPlaceholder')} value={riderText}
              onChange={(e) => { const v = e.target.value; setRiderText(v); const code = v.split(' ')[0]; const r = riders.data?.find((x) => x.rider_code === code); setRiderId(r?.id ?? ''); }} />
            {riderText && <button type="button" aria-label={t('dash.clearRider')} className="absolute top-2.5 left-2 text-ink-3 hover:text-ink" onClick={() => { setRiderText(''); setRiderId(''); }}><X className="size-4" /></button>}
            <datalist id="dash-riders">
              {[...(riders.data ?? [])].filter((r) => !cityId || r.city_id === cityId).sort((a, b) => a.rider_code.localeCompare(b.rider_code))
                .map((r) => <option key={r.id} value={`${r.rider_code} · ${lang === 'ar' ? (r.full_name_ar || r.full_name) : r.full_name}`} />)}
            </datalist>
          </div>
        </label>
      </div>

      {failed && <div className="mb-4"><Alert>{t('common.error')}</Alert></div>}

      {selectedRider ? (
        <RiderView rider={selectedRider} range={range} cityName={cityName(selectedRider.city_id)}
          team={{ orders: totals.orders, hours: totals.hours, riderDays: totals.riderDays, days: totals.days, cityLabel: cityId ? cityName(cityId) : t('dash.allCities') }}
          rank={rankOf(selectedRider.id)} />
      ) : (<>
      <div className="grid gap-4 grid-cols-2 lg:grid-cols-5 mb-6">
        <Kpi icon={<Package className="size-5" />} label={t('dash.kpi.orders')} value={loading ? '…' : fmtInt(totals.orders)}
          sub={totals.days ? t('dash.kpi.perDay', { v: fmtInt(ratio(totals.orders, totals.days)) }) : undefined} />
        <Kpi icon={<Clock className="size-5" />} label={t('dash.kpi.hours')} value={loading ? '…' : fmtInt(totals.hours)}
          sub={totals.actual ? t('dash.kpi.actual') : totals.scheduled ? t('dash.kpi.scheduled') : undefined} />
        <Kpi icon={<Gauge className="size-5" />} label={t('dash.kpi.oph')} value={loading ? '…' : totals.hours ? fmt1(avgOph) : '—'} />
        <Kpi icon={<Users className="size-5" />} label={t('dash.kpi.active')} value={loading ? '…' : `${totals.active} / ${totals.inScope}`} sub={t('dash.kpi.activeSub')} />
        <Kpi icon={<Package className="size-5" />} label={t('dash.kpi.perRider')} value={loading ? '…' : totals.riderDays ? fmt1(ratio(totals.orders, totals.riderDays)) : '—'}
          sub={totals.riderDays ? t('dash.kpi.perRiderSub', { h: fmt1(ratio(totals.hours, totals.riderDays)) }) : undefined} />
      </div>

      {loading ? <div className="card p-10 flex justify-center"><Spinner /></div> : !hasData ? (
        <div className="card mb-6">
          <EmptyState icon={<Info className="size-10" />} title={t('dash.noData')} body={can('data_import', 'create') ? t('dash.noDataImport') : t('dash.noDataBody')} />
        </div>
      ) : (
        <>
          {insights.length > 0 && (
            <div className="card p-5 mb-6">
              <h3 className="font-semibold text-sm mb-2">{t('dash.insights')}</h3>
              <ul className="space-y-1.5 text-sm text-ink-2 list-disc ps-5">{insights.map((s, i) => <li key={i}>{s}</li>)}</ul>
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-2 mb-6">
            {/* two separate charts instead of a dual axis */}
            <ChartCard title={t('dash.charts.dailyOrders')}>
              <ResponsiveContainer>
                <BarChart data={dailySeries} margin={{ top: 8, right: 8, bottom: 0, left: -12 }} barCategoryGap={2}>
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={16} />
                  <YAxis tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={false} allowDecimals={false} />
                  <Tooltip cursor={{ fill: 'rgba(29,29,27,0.04)' }} contentStyle={tooltipStyle} formatter={(v, _k, item) => [`${fmtInt(Number(v))} · ${t('dash.ridersN', { count: item.payload.riders })} · ${t('dash.avgPerRider', { v: fmt1(item.payload.avg) })}`, t('dash.kpi.orders')]} />
                  <Bar isAnimationActive={false} dataKey="orders" fill={SERIES} radius={[4, 4, 0, 0]} maxBarSize={24} />
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>
            <ChartCard title={t('dash.charts.dailyHours')}>
              <ResponsiveContainer>
                <LineChart data={dailySeries} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={16} />
                  <YAxis tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={false} />
                  <Tooltip contentStyle={tooltipStyle} formatter={(v) => [fmt1(Number(v)), t('dash.kpi.hours')]} />
                  <Line isAnimationActive={false} type="monotone" dataKey="hours" stroke={SERIES} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} />
                </LineChart>
              </ResponsiveContainer>
            </ChartCard>
            <ChartCard title={t('dash.charts.byCity')} subtitle={t('dash.charts.byCitySub')}>
              <ResponsiveContainer>
                <BarChart data={cityStats} layout="vertical" margin={{ top: 0, right: 40, bottom: 0, left: 8 }} barCategoryGap={6}>
                  <CartesianGrid horizontal={false} stroke={GRID} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={false} allowDecimals={false} />
                  <YAxis type="category" dataKey="city" width={110} tick={{ fontSize: 12, fill: '#5F5E5A' }} tickLine={false} axisLine={false} />
                  <Tooltip cursor={{ fill: 'rgba(29,29,27,0.04)' }} contentStyle={tooltipStyle}
                    formatter={(v, _k, item) => [`${fmtInt(Number(v))} · ${t('dash.kpi.oph')}: ${fmt1(item.payload.oph)} · ${t('dash.ridersN', { count: item.payload.riders })} · ${t('dash.avgPerRider', { v: fmt1(item.payload.opd) })}`, t('dash.kpi.orders')]} />
                  <Bar isAnimationActive={false} dataKey="orders" fill={SERIES} radius={[0, 4, 4, 0]} maxBarSize={24} label={{ position: 'right', fontSize: 11, fill: '#5F5E5A', formatter: (v: unknown) => fmtInt(Number(v)) }} />
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>
            <ChartCard title={t('dash.charts.top10')}>
              <ResponsiveContainer>
                <BarChart data={top10} layout="vertical" margin={{ top: 0, right: 40, bottom: 0, left: 8 }} barCategoryGap={4}>
                  <CartesianGrid horizontal={false} stroke={GRID} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={false} allowDecimals={false} />
                  <YAxis type="category" dataKey="label" width={70} tick={{ fontSize: 11, fill: '#5F5E5A' }} tickLine={false} axisLine={false} />
                  <Tooltip cursor={{ fill: 'rgba(29,29,27,0.04)' }} contentStyle={tooltipStyle} formatter={(v, _k, item) => [fmtInt(Number(v)), item.payload.name]} />
                  <Bar isAnimationActive={false} dataKey="orders" fill={SERIES} radius={[0, 4, 4, 0]} maxBarSize={20} label={{ position: 'right', fontSize: 11, fill: '#5F5E5A' }} />
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>

          {scatter.length > 0 && (
            <div className="mb-6">
              <ChartCard title={t('dash.charts.productivity')} subtitle={t('dash.charts.productivitySub', { avg: fmt1(avgOph) })}>
                <ResponsiveContainer>
                  <ScatterChart margin={{ top: 8, right: 16, bottom: 16, left: -4 }}>
                    <CartesianGrid stroke={GRID} />
                    <XAxis type="number" dataKey="hours" name={t('dash.kpi.hours')} tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={{ stroke: GRID }}
                      label={{ value: t('dash.kpi.hours'), position: 'insideBottom', offset: -8, fontSize: 11, fill: AXIS }} />
                    <YAxis type="number" dataKey="orders" name={t('dash.kpi.orders')} tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={false} />
                    <ZAxis range={[64, 64]} />
                    {scatter.length > 0 && (
                      <ReferenceLine stroke="#5F5E5A" strokeDasharray="6 4" strokeWidth={1.5}
                        segment={[{ x: 0, y: 0 }, { x: Math.max(...scatter.map((s) => s.hours)), y: Math.max(...scatter.map((s) => s.hours)) * avgOph }]}
                        label={{ value: t('dash.avgLine', { avg: fmt1(avgOph) }), position: 'insideTopRight', fontSize: 11, fill: '#5F5E5A' }} />
                    )}
                    <Tooltip contentStyle={tooltipStyle} cursor={{ strokeDasharray: '3 3' }}
                      formatter={(v, name) => [typeof v === 'number' ? fmt1(v) : String(v), String(name)]}
                      labelFormatter={() => ''} />
                    <Scatter isAnimationActive={false} data={scatter} fill={SERIES} stroke="#fff" strokeWidth={2} />
                  </ScatterChart>
                </ResponsiveContainer>
              </ChartCard>
            </div>
          )}
        </>
      )}

      {/* riders by ID and city: the table view of every chart above */}
      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-line">
          <h3 className="font-semibold text-sm">{t('dash.table.title')}</h3>
          <div className="flex gap-2">
            <div className="relative">
              <Search className="size-4 absolute top-3 start-3 text-ink-3" />
              <input className="input ps-9 w-56" placeholder={t('dash.table.search')} value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {can('dashboard', 'export') && (
              <button onClick={exportCsv} className="inline-flex items-center gap-1.5 h-10 px-3 rounded-lg border border-line-strong text-sm hover:bg-surface-muted">
                <Download className="size-4" />CSV
              </button>
            )}
          </div>
        </div>
        <div className="overflow-x-auto max-h-[560px]">
          <table className="w-full">
            <thead className="sticky top-0 z-10"><tr>
              {th('rider_code', t('dash.table.riderId'))}<th className="th">{t('dash.table.name')}</th>{th('city', t('dash.city'))}
              {th('days', t('dash.table.days'))}{th('orders', t('dash.kpi.orders'))}{th('hours', t('dash.kpi.hours'))}
              {th('oph', t('dash.kpi.oph'))}{th('opd', t('dash.table.opd'))}
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-surface-muted/40 cursor-pointer" title={t('dash.openRider')}
                  onClick={() => { setRiderId(r.id); setRiderText(`${r.rider_code} · ${r.name}`); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
                  <td className="td tabular-nums" dir="ltr">{r.rider_code}</td>
                  <td className="td">{r.name}</td>
                  <td className="td">{r.city}</td>
                  <td className="td tabular-nums">{r.days}</td>
                  <td className="td tabular-nums font-medium">{fmtInt(r.orders)}</td>
                  <td className="td tabular-nums">{fmt1(r.hours)}</td>
                  <td className="td tabular-nums">{r.hours ? fmt1(r.oph) : '—'}</td>
                  <td className="td tabular-nums">{r.days ? fmt1(r.opd) : '—'}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={8}><EmptyState title={t('common.noResults')} /></td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      </>)}
    </>
  );
}
