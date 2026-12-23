import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BadgeCheck, Calculator, Download, Plus, Search, Upload, Wallet } from 'lucide-react';
import clsx from 'clsx';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { localized } from '../../i18n';
import { iso } from '../../lib/dateRange';
import { downloadText, parseFile } from '../../lib/files';
import { cellToString, toCsv } from '../../lib/riderImport';
import { Alert, Badge, Button, EmptyState, Field, Modal, Spinner } from '../../components/ui';
import { money, monthLabel, type Line, type Period, type RiderLite, type SalaryBand, type SalarySystem } from './types';

const lastMonth = () => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth() - 1, 1)).slice(0, 7); };
const STATUS_TONE = { draft: 'neutral', calculated: 'brand', approved: 'success', paid: 'success' } as const;

export default function PayrollMonths() {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const periods = useQuery({ queryKey: ['payroll-periods'], queryFn: async () => {
    const { data, error } = await supabase.from('payroll_periods').select('*').order('month', { ascending: false }); if (error) throw error; return data as Period[];
  } });
  const totals = useQuery({ queryKey: ['payroll-totals'], queryFn: async () => {
    const { data, error } = await supabase.from('payroll_lines').select('period_id,net_amount,issue'); if (error) throw error;
    const m = new Map<string, { riders: number; net: number; issues: number }>();
    (data as { period_id: string; net_amount: number; issue: string | null }[]).forEach((l) => {
      const x = m.get(l.period_id) ?? { riders: 0, net: 0, issues: 0 }; x.riders++; x.net += Number(l.net_amount); if (l.issue) x.issues++; m.set(l.period_id, x);
    });
    return m;
  } });

  if (openId) {
    const p = periods.data?.find((x) => x.id === openId);
    if (p) return <PayrollMonth period={p} onBack={() => setOpenId(null)} />;
  }

  return (
    <>
      <div className="card">
        <div className="flex items-center justify-between p-4 border-b border-line">
          <h3 className="font-semibold text-sm">{t('payroll.months')}</h3>
          {can('payroll', 'create') && <Button icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>{t('payroll.newMonth')}</Button>}
        </div>
        {periods.isLoading ? <div className="p-10 flex justify-center"><Spinner /></div> : !periods.data?.length ? (
          <EmptyState icon={<Wallet className="size-10" />} title={t('payroll.noMonths')} body={t('payroll.noMonthsBody')} />
        ) : (
          <table className="w-full">
            <thead><tr><th className="th">{t('payroll.month')}</th><th className="th">{t('common.status')}</th><th className="th">{t('payroll.riders')}</th><th className="th">{t('payroll.net')}</th><th className="th" /></tr></thead>
            <tbody>
              {periods.data.map((p) => {
                const x = totals.data?.get(p.id);
                return (
                  <tr key={p.id} className="hover:bg-surface-muted/40 cursor-pointer" onClick={() => setOpenId(p.id)}>
                    <td className="td font-medium">{monthLabel(p.month, i18n.language)}</td>
                    <td className="td"><div className="flex gap-1"><Badge tone={STATUS_TONE[p.status]}>{t(`payroll.status.${p.status}`)}</Badge>{x?.issues ? <Badge tone="warning">{t('payroll.issuesN', { count: x.issues })}</Badge> : null}</div></td>
                    <td className="td tabular-nums">{x?.riders ?? 0}</td>
                    <td className="td tabular-nums font-medium">{money(x?.net ?? 0)}</td>
                    <td className="td text-end"><ArrowRight className="size-4 inline text-ink-3 rtl:rotate-180" /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {adding && <NewMonthModal existing={periods.data?.map((p) => p.month) ?? []} onClose={() => setAdding(false)}
        onCreated={(id) => { setAdding(false); void qc.invalidateQueries({ queryKey: ['payroll-periods'] }).then(() => setOpenId(id)); }} />}
    </>
  );
}

function NewMonthModal({ existing, onClose, onCreated }: { existing: string[]; onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const [month, setMonth] = useState(lastMonth);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    const m = `${month}-01`;
    if (existing.includes(m)) return setError(t('payroll.monthExists'));
    setBusy(true); setError(null);
    const { data, error: e } = await supabase.from('payroll_periods').insert({ month: m }).select('id').single();
    setBusy(false);
    if (e) return setError(e.message);
    onCreated(data.id);
  };
  return (
    <Modal open onClose={onClose} title={t('payroll.newMonth')}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button><Button loading={busy} onClick={() => void create()}>{t('common.save')}</Button></>}>
      <Field label={t('payroll.month')}><input type="month" className="input" dir="ltr" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
    </Modal>
  );
}

function PayrollMonth({ period, onBack }: { period: Period; onBack: () => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { can } = useAuth();
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const locked = period.status === 'approved' || period.status === 'paid';
  const canCalc = can('payroll', 'create') && !locked;
  const canEditLine = (can('payroll', 'edit') || can('payroll', 'create')) && !locked;

  const lines = useQuery({ queryKey: ['payroll-lines', period.id], queryFn: async () => {
    const { data, error } = await supabase.from('payroll_lines').select('*').eq('period_id', period.id); if (error) throw error;
    return (data as Line[]).map((l) => ({ ...l, avg_distance_km: l.avg_distance_km === null ? null : Number(l.avg_distance_km), base_amount: l.base_amount === null ? null : Number(l.base_amount), additions: Number(l.additions), deductions: Number(l.deductions), net_amount: Number(l.net_amount) }));
  } });
  const riders = useQuery({ queryKey: ['riders-lite'], queryFn: async () => (await supabase.from('riders').select('id,rider_code,full_name,full_name_ar,city_id,employment_status').order('rider_code')).data as RiderLite[] });
  const systems = useQuery({ queryKey: ['salary-systems'], queryFn: async () => (await supabase.from('salary_systems').select('*')).data as SalarySystem[] });
  const bands = useQuery({ queryKey: ['salary-bands'], queryFn: async () => (await supabase.from('salary_bands').select('*')).data as SalaryBand[] });
  const coverage = useQuery({ queryKey: ['payroll-coverage', period.month], queryFn: async () => {
    const end = new Date(period.month + 'T00:00:00'); end.setMonth(end.getMonth() + 1); end.setDate(0);
    const { data, error } = await supabase.rpc('performance_daily', { p_from: period.month, p_to: iso(end), p_city: null });
    if (error) throw error;
    return { days: (data as { orders_completed: number }[]).filter((d) => Number(d.orders_completed) > 0).length, inMonth: end.getDate() };
  } });

  const riderOf = (id: string) => riders.data?.find((r) => r.id === id);
  const sysOf = (id: string | null) => systems.data?.find((s) => s.id === id);
  const bandOf = (id: string | null) => bands.data?.find((b) => b.id === id);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['payroll-lines', period.id] }), qc.invalidateQueries({ queryKey: ['payroll-periods'] }), qc.invalidateQueries({ queryKey: ['payroll-totals'] })]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (lines.data ?? []).filter((l) => {
      const r = riderOf(l.rider_id);
      return (!onlyIssues || l.issue) && (!needle || r?.rider_code.includes(needle) || r?.full_name.toLowerCase().includes(needle) || (r?.full_name_ar ?? '').includes(needle));
    }).sort((a, b) => (riderOf(a.rider_id)?.rider_code ?? '').localeCompare(riderOf(b.rider_id)?.rider_code ?? ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines.data, riders.data, q, onlyIssues]);
  const sum = (lines.data ?? []).reduce((a, l) => ({ orders: a.orders + l.orders, base: a.base + (l.base_amount ?? 0), add: a.add + l.additions, ded: a.ded + l.deductions, net: a.net + l.net_amount, issues: a.issues + (l.issue ? 1 : 0) }), { orders: 0, base: 0, add: 0, ded: 0, net: 0, issues: 0 });

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key); setError(null); setInfo(null);
    try { await fn(); await refresh(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };
  const calculate = () => run('calc', async () => {
    const { data, error } = await supabase.rpc('calculate_payroll', { p_period: period.id }); if (error) throw error;
    const d = data as { lines: number; issues: number };
    setInfo(d.issues ? t('payroll.calcIssues', { lines: d.lines, issues: d.issues }) : t('payroll.calcOk', { lines: d.lines }));
  });
  const approve = () => run('approve', async () => { const { error } = await supabase.rpc('approve_payroll', { p_period: period.id }); if (error) throw error; });
  const markPaid = () => run('paid', async () => { const { error } = await supabase.from('payroll_periods').update({ status: 'paid' }).eq('id', period.id); if (error) throw error; });
  const saveLine = (id: string, patch: Partial<Line>) => run('line', async () => { const { error } = await supabase.from('payroll_lines').update(patch).eq('id', id); if (error) throw error; });

  // monthly average distance from a file: Rider Id + average distance
  const importDistances = (f: File) => run('dist', async () => {
    const parsed = await parseFile(f);
    const h = parsed.headers.map((x) => x.toLowerCase());
    const idCol = h.findIndex((x) => x.includes('rider'));
    const kmCol = h.findIndex((x) => x.includes('dist') || x.includes('km') || x.includes('مسافة'));
    if (idCol < 0 || kmCol < 0) throw new Error(t('payroll.distFileCols'));
    const byCode = new Map((riders.data ?? []).map((r) => [r.rider_code, r.id]));
    const lineByRider = new Map((lines.data ?? []).map((l) => [l.rider_id, l]));
    let ok = 0; const bad: string[] = [];
    for (const row of parsed.body) {
      const code = cellToString(row[idCol]); if (!code) continue;
      const km = Number(String(row[kmCol] ?? '').replace(',', '.'));
      const line = lineByRider.get(byCode.get(code) ?? '');
      if (!line || !Number.isFinite(km) || km < 0 || km > 100) { bad.push(code); continue; }
      const { error } = await supabase.from('payroll_lines').update({ avg_distance_km: Math.round(km * 100) / 100 }).eq('id', line.id);
      if (error) throw error; ok++;
    }
    setInfo(t('payroll.distImported', { ok, bad: bad.length }) + (bad.length ? ` (${bad.slice(0, 10).join(', ')})` : ''));
  });

  const exportCsv = () => {
    downloadText(`payroll-${period.month.slice(0, 7)}.csv`, toCsv(
      ['Rider ID', 'Name', 'Salary system', 'Distance band', 'Avg distance km', 'Orders', 'Base amount', 'Additions', 'Deductions', 'Net', 'Issue', 'Notes'],
      rows.map((l) => { const r = riderOf(l.rider_id); const s = sysOf(l.system_id); const b = bandOf(l.band_id);
        return [r?.rider_code ?? '', r?.full_name ?? '', s?.name_en ?? '', b && s?.uses_distance ? b.name_en : '', l.avg_distance_km?.toString() ?? '', String(l.orders), l.base_amount?.toFixed(2) ?? '', l.additions.toFixed(2), l.deductions.toFixed(2), l.net_amount.toFixed(2), l.issue ?? '', l.notes ?? '']; })));
    void supabase.rpc('log_export', { p_module: 'payroll', p_details: { month: period.month, count: rows.length } });
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" onClick={onBack}>← {t('payroll.months')}</Button>
          <h2 className="text-lg font-semibold">{monthLabel(period.month, lang)}</h2>
          <Badge tone={STATUS_TONE[period.status]}>{t(`payroll.status.${period.status}`)}</Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEditLine && <>
            <input ref={fileInput} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importDistances(f); e.target.value = ''; }} />
            <Button variant="secondary" loading={busy === 'dist'} disabled={!lines.data?.length} icon={<Upload className="size-4" />} onClick={() => fileInput.current?.click()}>{t('payroll.importDistance')}</Button>
          </>}
          {canCalc && <Button variant="secondary" loading={busy === 'calc'} icon={<Calculator className="size-4" />} onClick={() => void calculate()}>{t('payroll.calculate')}</Button>}
          {can('payroll', 'approve') && period.status === 'calculated' && <Button loading={busy === 'approve'} disabled={sum.issues > 0} icon={<BadgeCheck className="size-4" />} onClick={() => void approve()}>{t('payroll.approve')}</Button>}
          {can('payroll', 'approve') && period.status === 'approved' && <Button variant="secondary" loading={busy === 'paid'} onClick={() => void markPaid()}>{t('payroll.markPaid')}</Button>}
          {can('payroll', 'export') && <Button variant="secondary" icon={<Download className="size-4" />} onClick={exportCsv}>CSV</Button>}
        </div>
      </div>

      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {info && <div className="mb-4"><Alert tone="info">{info}</Alert></div>}
      {coverage.data && coverage.data.days < coverage.data.inMonth && !locked && (
        <div className="mb-4"><Alert tone="warning">{t('payroll.coverageWarn', { days: coverage.data.days, total: coverage.data.inMonth })}</Alert></div>
      )}
      {period.status === 'draft' && (lines.data?.length ?? 0) > 0 && <div className="mb-4"><Alert tone="info">{t('payroll.needsRecalc')}</Alert></div>}

      <div className="grid gap-4 grid-cols-2 lg:grid-cols-5 mb-6">
        {[
          { k: 'payroll.riders', v: String(lines.data?.length ?? 0) },
          { k: 'payroll.orders', v: sum.orders.toLocaleString('en') },
          { k: 'payroll.base', v: money(sum.base) },
          { k: 'payroll.addDed', v: `+${money(sum.add)} / −${money(sum.ded)}` },
          { k: 'payroll.net', v: money(sum.net) },
        ].map((c) => <div key={c.k} className="card p-4"><div className="text-xs text-ink-2">{t(c.k)}</div><div className="text-xl font-semibold tabular-nums" dir="ltr">{c.v}</div></div>)}
      </div>

      <div className="card">
        <div className="flex flex-wrap items-center gap-3 p-4 border-b border-line">
          <div className="relative">
            <Search className="size-4 absolute top-3 start-3 text-ink-3" />
            <input className="input ps-9 w-60" placeholder={t('dash.table.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-brand-600" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} />{t('payroll.onlyIssues', { count: sum.issues })}</label>
        </div>
        {lines.isLoading ? <div className="p-10 flex justify-center"><Spinner /></div> : !lines.data?.length ? (
          <EmptyState icon={<Calculator className="size-10" />} title={t('payroll.notCalculated')} body={t('payroll.notCalculatedBody')} />
        ) : (
          <div className="overflow-x-auto max-h-[600px]">
            <table className="w-full">
              <thead className="sticky top-0 z-10"><tr>
                <th className="th">{t('dash.table.riderId')}</th><th className="th">{t('dash.table.name')}</th><th className="th">{t('payroll.system')}</th>
                <th className="th">{t('payroll.avgKm')}</th><th className="th">{t('payroll.orders')}</th><th className="th">{t('payroll.base')}</th>
                <th className="th">{t('payroll.additions')}</th><th className="th">{t('payroll.deductions')}</th><th className="th">{t('payroll.net')}</th><th className="th">{t('payroll.notes')}</th>
              </tr></thead>
              <tbody>
                {rows.map((l) => {
                  const r = riderOf(l.rider_id); const s = sysOf(l.system_id); const b = bandOf(l.band_id);
                  return (
                    <tr key={l.id} className={clsx(l.issue && 'bg-warning-soft/40')}>
                      <td className="td tabular-nums" dir="ltr">{r?.rider_code}</td>
                      <td className="td text-sm">{r ? (lang === 'ar' ? (r.full_name_ar || r.full_name) : r.full_name) : '—'}</td>
                      <td className="td text-sm">
                        {s ? localized(s, lang) : '—'}
                        {s?.uses_distance && b && <div className="text-xs text-ink-2">{localized(b, lang)}</div>}
                        {l.issue && <div><Badge tone="warning">{t(`payroll.issue.${l.issue}`)}</Badge></div>}
                      </td>
                      <td className="td">
                        {s?.uses_distance ? (canEditLine
                          ? <NumCell value={l.avg_distance_km} step="0.01" onSave={(v) => void saveLine(l.id, { avg_distance_km: v })} />
                          : <span className="tabular-nums">{l.avg_distance_km ?? '—'}</span>) : <span className="text-ink-3">—</span>}
                      </td>
                      <td className="td tabular-nums">{l.orders.toLocaleString('en')}</td>
                      <td className="td tabular-nums">{money(l.base_amount)}</td>
                      <td className="td">{canEditLine ? <NumCell value={l.additions} step="0.01" onSave={(v) => void saveLine(l.id, { additions: v ?? 0 })} /> : <span className="tabular-nums">{money(l.additions)}</span>}</td>
                      <td className="td">{canEditLine ? <NumCell value={l.deductions} step="0.01" onSave={(v) => void saveLine(l.id, { deductions: v ?? 0 })} /> : <span className="tabular-nums">{money(l.deductions)}</span>}</td>
                      <td className="td tabular-nums font-semibold">{money(l.net_amount)}</td>
                      <td className="td">{canEditLine ? <TextCell value={l.notes ?? ''} onSave={(v) => void saveLine(l.id, { notes: v || null })} /> : <span className="text-sm">{l.notes ?? ''}</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function NumCell({ value, step, onSave }: { value: number | null; step: string; onSave: (v: number | null) => void }) {
  const [v, setV] = useState(value === null ? '' : String(value));
  const commit = () => {
    const n = v.trim() === '' ? null : Number(v);
    if (n !== null && (!Number.isFinite(n) || n < 0)) { setV(value === null ? '' : String(value)); return; }
    if (n !== value) onSave(n);
  };
  return <input className="input h-8 w-24 tabular-nums" type="number" min={0} step={step} dir="ltr" value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}
function TextCell({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  return <input className="input h-8 w-40" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() !== value && onSave(v.trim())} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}
