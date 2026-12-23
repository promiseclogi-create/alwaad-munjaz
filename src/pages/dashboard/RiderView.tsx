import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDown, ArrowUp, CalendarDays, Clock, Download, Gauge, Info, Package, Trophy } from 'lucide-react';
import clsx from 'clsx';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { eachDay } from '../../lib/dateRange';
import { downloadText } from '../../lib/files';
import { toCsv } from '../../lib/riderImport';
import { Alert, EmptyState, Spinner } from '../../components/ui';
import { ChartCard, Kpi } from './shared';
import { AXIS, GRID, SERIES, fmt1, fmtInt, n, ratio, type RiderRow } from './format';

interface Day { work_date: string; orders_completed: number | null; orders_cancelled: number | null; working_hours: number | null; actual_hours: number | null }
interface Team { orders: number; hours: number; riderDays: number; days: number; cityLabel: string }

function Compare({ label, mine, avg, digits = 1 }: { label: string; mine: number; avg: number; digits?: number }) {
  const diff = avg ? ratio(mine - avg, avg) * 100 : null;
  const up = (diff ?? 0) >= 0;
  const f = (v: number) => v.toLocaleString('en', { maximumFractionDigits: digits, minimumFractionDigits: digits });
  return (
    <tr>
      <td className="td">{label}</td>
      <td className="td tabular-nums font-semibold">{f(mine)}</td>
      <td className="td tabular-nums text-ink-2">{avg ? f(avg) : '—'}</td>
      <td className="td tabular-nums">
        {diff === null ? '—' : (
          <span className={clsx('inline-flex items-center gap-1 font-medium', up ? 'text-success' : 'text-danger')}>
            {up ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}<bdi dir="ltr">{up ? '+' : '−'}{fmt1(Math.abs(diff))}%</bdi>
          </span>
        )}
      </td>
    </tr>
  );
}

export default function RiderView({ rider, range, cityName, team, rank }: {
  rider: RiderRow; range: { from: string; to: string }; cityName: string; team: Team; rank: { pos: number | null; of: number };
}) {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const name = i18n.language === 'ar' ? (rider.full_name_ar || rider.full_name) : rider.full_name;

  const q = useQuery({
    queryKey: ['perf', 'one-rider', rider.id, range],
    queryFn: async () => {
      const { data, error } = await supabase.from('rider_performance')
        .select('work_date,orders_completed,orders_cancelled,working_hours,actual_hours')
        .eq('rider_id', rider.id).gte('work_date', range.from).lte('work_date', range.to).order('work_date');
      if (error) throw error;
      return data as Day[];
    },
  });

  const s = useMemo(() => {
    const days = (q.data ?? []).map((d) => {
      const orders = n(d.orders_completed); const hours = n(d.actual_hours) || n(d.working_hours);
      return { date: d.work_date, orders, cancelled: n(d.orders_cancelled), hours, worked: orders > 0 || hours > 0,
        missingOrders: d.orders_completed === null, missingHours: d.actual_hours === null && d.working_hours === null };
    });
    const worked = days.filter((d) => d.worked);
    const orders = worked.reduce((a, d) => a + d.orders, 0);
    const hours = worked.reduce((a, d) => a + d.hours, 0);
    const cancelled = days.reduce((a, d) => a + d.cancelled, 0);
    const best = [...worked].sort((a, b) => b.orders - a.orders)[0];
    return { days, worked, orders, hours, cancelled, best, opd: ratio(orders, worked.length), hpd: ratio(hours, worked.length), oph: ratio(orders, hours) };
  }, [q.data]);

  // team averages per rider who actually worked each day (same rule as the dashboard)
  const teamOpd = ratio(team.orders, team.riderDays);
  const teamHpd = ratio(team.hours, team.riderDays);
  const teamOph = ratio(team.orders, team.hours);

  const series = useMemo(() => {
    const map = new Map(s.days.map((d) => [d.date, d]));
    const all = eachDay(range.from, range.to);
    if (all.length > 400) return [];
    return all.map((day) => { const d = map.get(day); return { day: day.slice(5), orders: d?.orders ?? 0, hours: d ? Math.round(d.hours * 10) / 10 : null }; });
  }, [s.days, range.from, range.to]);

  const insights: string[] = [];
  if (s.worked.length) {
    if (s.best) insights.push(t('dash.r.insight.best', { date: s.best.date, orders: fmtInt(s.best.orders) }));
    if (teamOpd) {
      const diff = ratio(s.opd - teamOpd, teamOpd) * 100;
      insights.push(t(diff >= 0 ? 'dash.r.insight.aboveOrders' : 'dash.r.insight.belowOrders', { pct: fmt1(Math.abs(diff)) }));
    }
    if (teamOph && s.hours) {
      const diff = ratio(s.oph - teamOph, teamOph) * 100;
      insights.push(t(diff >= 0 ? 'dash.r.insight.aboveOph' : 'dash.r.insight.belowOph', { pct: fmt1(Math.abs(diff)) }));
    }
    const idle = s.days.filter((d) => !d.worked).length;
    if (idle) insights.push(t('dash.r.insight.idle', { count: idle }));
    const ordersOnly = s.days.filter((d) => d.worked && d.missingHours).length;
    if (ordersOnly) insights.push(t('dash.r.insight.noHours', { count: ordersOnly }));
    if (s.cancelled) insights.push(t('dash.r.insight.cancel', { count: s.cancelled }));
  }

  const exportCsv = () => {
    downloadText(`rider-${rider.rider_code}-${range.from}_${range.to}.csv`, toCsv(
      ['Date', 'Rider ID', 'Name', 'Orders', 'Cancelled', 'Hours', 'Orders per hour', 'Worked'],
      s.days.map((d) => [d.date, rider.rider_code, name, String(d.orders), String(d.cancelled), d.hours.toFixed(2), d.hours ? (d.orders / d.hours).toFixed(2) : '', d.worked ? 'yes' : 'no'])));
    void supabase.rpc('log_export', { p_module: 'dashboard', p_details: { report: 'rider_daily', rider: rider.rider_code, ...range } });
  };

  const tooltipStyle = { borderRadius: 8, border: `1px solid ${GRID}`, fontSize: 12 };
  return (
    <>
      <div className="card p-4 mb-6 flex flex-wrap items-center gap-x-6 gap-y-1">
        <div className="text-lg font-semibold"><bdi dir="ltr">{rider.rider_code}</bdi> · {name}</div>
        <div className="text-sm text-ink-2">{t('dash.city')}: {cityName}</div>
        <div className="text-sm text-ink-2">{t('dash.r.comparedWith', { scope: team.cityLabel })}</div>
      </div>

      {q.error && <div className="mb-4"><Alert>{t('common.error')}</Alert></div>}
      {q.isLoading ? <div className="card p-10 flex justify-center"><Spinner /></div> : !s.days.length ? (
        <div className="card mb-6"><EmptyState icon={<Info className="size-10" />} title={t('dash.r.noData')} /></div>
      ) : (
        <>
          <div className="grid gap-4 grid-cols-2 lg:grid-cols-5 mb-6">
            <Kpi icon={<Package className="size-5" />} label={t('dash.kpi.orders')} value={fmtInt(s.orders)} sub={t('dash.r.perWorkedDay', { v: fmt1(s.opd) })} />
            <Kpi icon={<Clock className="size-5" />} label={t('dash.kpi.hours')} value={fmt1(s.hours)} sub={t('dash.r.perWorkedDay', { v: fmt1(s.hpd) })} />
            <Kpi icon={<Gauge className="size-5" />} label={t('dash.kpi.oph')} value={s.hours ? fmt1(s.oph) : '—'} sub={teamOph ? t('dash.r.teamAvg', { v: fmt1(teamOph) }) : undefined} />
            <Kpi icon={<CalendarDays className="size-5" />} label={t('dash.table.days')} value={`${s.worked.length} / ${team.days || s.days.length}`} sub={t('dash.r.daysSub')} />
            <Kpi icon={<Trophy className="size-5" />} label={t('dash.r.rank')} value={rank.pos ? `#${rank.pos} / ${rank.of}` : '—'} sub={t('dash.r.rankSub')} />
          </div>

          <div className="grid gap-6 lg:grid-cols-2 mb-6">
            <div className="card">
              <h3 className="font-semibold text-sm p-4 pb-2">{t('dash.r.vsTeam')}</h3>
              <table className="w-full">
                <thead><tr><th className="th"></th><th className="th">{t('dash.r.thisRider')}</th><th className="th">{t('dash.r.teamCol')}</th><th className="th">{t('dash.r.diff')}</th></tr></thead>
                <tbody>
                  <Compare label={t('dash.r.ordersPerDay')} mine={s.opd} avg={teamOpd} />
                  <Compare label={t('dash.r.hoursPerDay')} mine={s.hpd} avg={teamHpd} />
                  <Compare label={t('dash.kpi.oph')} mine={s.oph} avg={teamOph} digits={2} />
                </tbody>
              </table>
              <p className="text-xs text-ink-3 p-4 pt-2">{t('dash.r.vsTeamNote')}</p>
            </div>
            <div className="card p-5">
              <h3 className="font-semibold text-sm mb-3">{t('dash.insights')}</h3>
              {insights.length ? <ul className="space-y-2 text-sm list-disc ps-5">{insights.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="text-sm text-ink-3">{t('dash.r.noWork')}</p>}
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2 mb-6">
            <ChartCard title={t('dash.r.dailyOrders')} subtitle={teamOpd ? t('dash.r.dashedTeam', { v: fmt1(teamOpd) }) : undefined}>
              <ResponsiveContainer>
                <BarChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: -12 }} barCategoryGap={2}>
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={16} />
                  <YAxis tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={false} allowDecimals={false} />
                  <Tooltip cursor={{ fill: 'rgba(29,29,27,0.04)' }} contentStyle={tooltipStyle} formatter={(v) => [fmtInt(Number(v)), t('dash.kpi.orders')]} />
                  {teamOpd > 0 && <ReferenceLine y={teamOpd} stroke="#5F5E5A" strokeDasharray="6 4" strokeWidth={1.5} />}
                  <Bar isAnimationActive={false} dataKey="orders" fill={SERIES} radius={[4, 4, 0, 0]} maxBarSize={24} />
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>
            <ChartCard title={t('dash.r.dailyHours')} subtitle={teamHpd ? t('dash.r.dashedTeamH', { v: fmt1(teamHpd) }) : undefined}>
              <ResponsiveContainer>
                <LineChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
                  <CartesianGrid vertical={false} stroke={GRID} />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={16} />
                  <YAxis tick={{ fontSize: 11, fill: AXIS }} tickLine={false} axisLine={false} />
                  <Tooltip contentStyle={tooltipStyle} formatter={(v) => [fmt1(Number(v)), t('dash.kpi.hours')]} />
                  {teamHpd > 0 && <ReferenceLine y={teamHpd} stroke="#5F5E5A" strokeDasharray="6 4" strokeWidth={1.5} />}
                  <Line isAnimationActive={false} type="monotone" dataKey="hours" stroke={SERIES} strokeWidth={2} dot={{ r: 3, fill: SERIES, stroke: '#fff', strokeWidth: 1 }} activeDot={{ r: 5, stroke: '#fff', strokeWidth: 2 }} />
                </LineChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>

          <div className="card">
            <div className="flex items-center justify-between gap-3 p-4 border-b border-line">
              <h3 className="font-semibold text-sm">{t('dash.r.dayByDay')}</h3>
              {can('dashboard', 'export') && (
                <button onClick={exportCsv} className="inline-flex items-center gap-1.5 h-10 px-3 rounded-lg border border-line-strong text-sm hover:bg-surface-muted">
                  <Download className="size-4" />CSV
                </button>
              )}
            </div>
            <div className="overflow-x-auto max-h-[480px]">
              <table className="w-full">
                <thead className="sticky top-0"><tr>
                  <th className="th">{t('perfImport.fields.work_date')}</th><th className="th">{t('dash.kpi.orders')}</th><th className="th">{t('perfImport.fields.orders_cancelled')}</th>
                  <th className="th">{t('dash.kpi.hours')}</th><th className="th">{t('dash.kpi.oph')}</th><th className="th">{t('common.status')}</th>
                </tr></thead>
                <tbody>
                  {[...s.days].reverse().map((d) => (
                    <tr key={d.date} className={clsx(!d.worked && 'text-ink-3')}>
                      <td className="td tabular-nums" dir="ltr">{d.date}</td>
                      <td className="td tabular-nums font-medium">{d.missingOrders ? '—' : fmtInt(d.orders)}</td>
                      <td className="td tabular-nums">{d.cancelled || '—'}</td>
                      <td className="td tabular-nums">{d.missingHours ? '—' : fmt1(d.hours)}</td>
                      <td className="td tabular-nums">{d.hours ? fmt1(d.orders / d.hours) : '—'}</td>
                      <td className="td text-xs">{d.worked ? t('dash.r.worked') : t('dash.r.notWorked')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </>
  );
}
