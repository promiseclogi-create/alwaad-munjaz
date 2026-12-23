import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BadgeCheck, Banknote, Calculator, CheckCircle2, Download, Eye, FileText, FileUp, PenLine, Plus, Search, Send, Trash2, Upload, Wallet } from 'lucide-react';
import Statement from './Statement';
import DeleteImportButton from '../../components/DeleteImportButton';
import { planColumns, readPayrollFile, type ColPlan, type ColRole } from '../../lib/payrollFile';
import type { CellValue } from '../../lib/riderImport';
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
  const { can, profile } = useAuth();
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [deleting, setDeleting] = useState(false);
  const files = useQuery({ queryKey: ['payroll-files', period.month], queryFn: async () => {
    const { data, error } = await supabase.from('import_history').select('id,file_name,status,created_at,imported_rows')
      .eq('kind', 'other').eq('column_mapping->>payroll_month', period.month).order('created_at', { ascending: false });
    if (error) throw error;
    return data as { id: string; file_name: string; status: string; created_at: string; imported_rows: number }[];
  } });
  const [q, setQ] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [adjFor, setAdjFor] = useState<Line | null>(null);
  const [stmtFor, setStmtFor] = useState<Line | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const locked = period.status === 'approved' || period.status === 'paid';
  const canCalc = can('payroll', 'create') && !locked;
  const canEditLine = (can('payroll', 'edit') || can('payroll', 'create')) && !locked;
  const lineLocked = (l: Line) => locked || !!l.approved_at;
  const canSelect = can('payroll', 'approve') && !locked;
  const selectable = (l: Line) => canSelect && !l.approved_at && !l.issue && l.base_amount !== null;

  const lines = useQuery({ queryKey: ['payroll-lines', period.id], queryFn: async () => {
    const { data, error } = await supabase.from('payroll_lines').select('*').eq('period_id', period.id); if (error) throw error;
    return (data as Line[]).map((l) => ({ ...l, avg_distance_km: l.avg_distance_km === null ? null : Number(l.avg_distance_km), base_amount: l.base_amount === null ? null : Number(l.base_amount), additions: Number(l.additions), deductions: Number(l.deductions), net_amount: Number(l.net_amount) }));
  } });
  const flags = useQuery({ queryKey: ['payroll-sig-flags', period.id], queryFn: async () => {
    const { data, error } = await supabase.rpc('payroll_signature_flags', { p_period: period.id }); if (error) throw error;
    return new Map((data as { line_id: string; rider_signed_at: string | null; admin_signed_at: string | null }[]).map((f) => [f.line_id, f]));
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
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['payroll-lines', period.id] }), qc.invalidateQueries({ queryKey: ['payroll-periods'] }), qc.invalidateQueries({ queryKey: ['payroll-totals'] }), qc.invalidateQueries({ queryKey: ['payroll-sig-flags', period.id] })]);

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
  const approveSelected = () => run('approveSel', async () => {
    const { data, error } = await supabase.rpc('approve_payroll_lines', { p_lines: [...selected], p_approve: true }); if (error) throw error;
    setSelected(new Set());
    setInfo(t('payroll.approvedSelected', { count: data as number }));
  });
  const releaseAll = () => run('release', async () => {
    const ids = (lines.data ?? []).filter((l) => lineLocked(l) && !l.released_at).map((l) => l.id);
    const { data, error } = await supabase.rpc('release_payroll_statements', { p_lines: ids, p_release: true }); if (error) throw error;
    setInfo(t('statement.admin.releasedAll', { count: data as number }));
  });
  const transferAll = () => run('transfer', async () => {
    const ids = (lines.data ?? []).filter((l) => lineLocked(l) && l.transfer_status !== 'transferred').map((l) => l.id);
    const { data, error } = await supabase.rpc('set_payroll_transfer', { p_lines: ids, p_transferred: true, p_note: null }); if (error) throw error;
    setInfo(t('statement.admin.transferredAll', { count: data as number }));
  });
  const unreleased = (lines.data ?? []).filter((l) => lineLocked(l) && !l.released_at).length;
  const untransferred = (lines.data ?? []).filter((l) => lineLocked(l) && l.transfer_status !== 'transferred').length;
  const approvedCount = (lines.data ?? []).filter((l) => l.approved_at).length;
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
      if (line.approved_at) continue;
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
            {canCalc && <Button variant="secondary" icon={<FileUp className="size-4" />} onClick={() => setUploading(true)}>{t('payroll.upload.button')}</Button>}
            <Button variant="secondary" loading={busy === 'dist'} disabled={!lines.data?.length} icon={<Upload className="size-4" />} onClick={() => fileInput.current?.click()}>{t('payroll.importDistance')}</Button>
          </>}
          {canCalc && <Button variant="secondary" loading={busy === 'calc'} icon={<Calculator className="size-4" />} onClick={() => void calculate()}>{t('payroll.calculate')}</Button>}
          {can('payroll', 'approve') && period.status === 'calculated' && <Button loading={busy === 'approve'} disabled={sum.issues > 0} icon={<BadgeCheck className="size-4" />} onClick={() => void approve()}>{t('payroll.approve')}</Button>}
          {can('payroll', 'approve') && period.status === 'approved' && <Button variant="secondary" loading={busy === 'paid'} onClick={() => void markPaid()}>{t('payroll.markPaid')}</Button>}
          {canSelect && selected.size > 0 && <Button loading={busy === 'approveSel'} disabled={period.status !== 'calculated'} title={period.status !== 'calculated' ? t('payroll.calcFirst') : undefined} icon={<BadgeCheck className="size-4" />} onClick={() => void approveSelected()}>{t('payroll.approveSelected', { count: selected.size })}</Button>}
          {can('payroll', 'approve') && unreleased > 0 && <Button loading={busy === 'release'} icon={<Send className="size-4" />} onClick={() => void releaseAll()}>{t('statement.admin.releaseAll', { count: unreleased })}</Button>}
          {can('payroll', 'edit') && untransferred > 0 && <Button variant="secondary" loading={busy === 'transfer'} icon={<Banknote className="size-4" />} onClick={() => void transferAll()}>{t('statement.admin.transferAll', { count: untransferred })}</Button>}
          {can('payroll', 'export') && <Button variant="secondary" icon={<Download className="size-4" />} onClick={exportCsv}>CSV</Button>}
          {profile?.is_super_admin && <Button variant="ghost" className="text-danger" icon={<Trash2 className="size-4" />} onClick={() => setDeleting(true)}>{t('payroll.del.button')}</Button>}
        </div>
      </div>

      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {info && <div className="mb-4"><Alert tone="info">{info}</Alert></div>}
      {coverage.data && coverage.data.days < coverage.data.inMonth && !locked && (
        <div className="mb-4"><Alert tone="warning">{t('payroll.coverageWarn', { days: coverage.data.days, total: coverage.data.inMonth })}</Alert></div>
      )}
      {!locked && approvedCount > 0 && <div className="mb-4"><Alert tone="info">{t('payroll.someApproved', { count: approvedCount, total: lines.data?.length ?? 0 })}</Alert></div>}
      {unreleased > 0 && <div className="mb-4"><Alert tone="info">{t('statement.admin.hiddenHint', { count: unreleased })}</Alert></div>}
      {period.status === 'draft' && (lines.data?.length ?? 0) > 0 && <div className="mb-4"><Alert tone="info">{t('payroll.needsRecalc')}</Alert></div>}

      {!!files.data?.length && (
        <div className="card mb-6">
          <div className="px-4 py-3 border-b border-line text-sm font-semibold">{t('payroll.filesTitle')}</div>
          <ul className="divide-y divide-line">
            {files.data.map((f) => (
              <li key={f.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                <FileUp className="size-4 text-ink-3" />
                <span className="flex-1 truncate" dir="auto">{f.file_name}</span>
                <span className="text-xs text-ink-3" dir="ltr">{new Date(f.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</span>
                {f.status === 'cancelled' ? <Badge tone="neutral">{t('delImport.deleted')}</Badge> : <span className="text-xs text-ink-2">{t('payroll.fileRiders', { count: f.imported_rows })}</span>}
                {f.status !== 'cancelled' && !locked && (can('payroll', 'create') || can('payroll', 'edit')) &&
                  <DeleteImportButton id={f.id} fileName={f.file_name} kind="payroll" onDone={(m) => { setInfo(m); void files.refetch(); void refresh(); }} />}
              </li>
            ))}
          </ul>
        </div>
      )}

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
                {canSelect && <th className="th w-8"><input type="checkbox" aria-label={t('payroll.selectAll')} className="size-4 accent-brand-600"
                  checked={rows.some(selectable) && rows.filter(selectable).every((l) => selected.has(l.id))}
                  onChange={(e) => setSelected(e.target.checked ? new Set(rows.filter(selectable).map((l) => l.id)) : new Set())} /></th>}
                <th className="th">{t('dash.table.riderId')}</th><th className="th">{t('dash.table.name')}</th><th className="th">{t('payroll.system')}</th>
                <th className="th">{t('payroll.avgKm')}</th><th className="th">{t('payroll.orders')}</th><th className="th">{t('payroll.base')}</th>
                <th className="th">{t('payroll.additions')}</th><th className="th">{t('payroll.deductions')}</th><th className="th">{t('payroll.net')}</th><th className="th">{t('statement.admin.col')}</th><th className="th">{t('payroll.notes')}</th>
              </tr></thead>
              <tbody>
                {rows.map((l) => {
                  const r = riderOf(l.rider_id); const s = sysOf(l.system_id); const b = bandOf(l.band_id);
                  return (
                    <tr key={l.id} className={clsx(l.issue && 'bg-warning-soft/40', l.approved_at && 'bg-success-soft/40')}>
                      {canSelect && <td className="td">{l.approved_at ? <BadgeCheck className="size-4 text-success" aria-label={t('payroll.lineApproved')} /> : (
                        <input type="checkbox" aria-label={t('payroll.selectRider')} className="size-4 accent-brand-600" disabled={!selectable(l)} checked={selected.has(l.id)}
                          onChange={(e) => setSelected((old) => { const n = new Set(old); if (e.target.checked) n.add(l.id); else n.delete(l.id); return n; })} />)}</td>}
                      <td className="td tabular-nums" dir="ltr">{r?.rider_code}</td>
                      <td className="td text-sm">{r ? (lang === 'ar' ? (r.full_name_ar || r.full_name) : r.full_name) : '—'}</td>
                      <td className="td text-sm">
                        {s ? localized(s, lang) : '—'}
                        {s?.uses_distance && b && <div className="text-xs text-ink-2">{localized(b, lang)}</div>}
                        {l.issue && <div><Badge tone="warning">{t(`payroll.issue.${l.issue}`)}</Badge></div>}
                        {l.approved_at && !locked && <div><Badge tone="success">{t('payroll.lineApproved')}</Badge></div>}
                      </td>
                      <td className="td">
                        {s?.uses_distance ? (canEditLine && !l.approved_at
                          ? <NumCell value={l.avg_distance_km} step="0.01" onSave={(v) => void saveLine(l.id, { avg_distance_km: v })} />
                          : <span className="tabular-nums">{l.avg_distance_km ?? '—'}</span>) : <span className="text-ink-3">—</span>}
                      </td>
                      <td className="td tabular-nums">{l.orders.toLocaleString('en')}
                        {l.warning?.split(',').map((w) => <div key={w}><Badge tone={w === 'capped' ? 'warning' : 'neutral'}>{t(`payroll.warn.${w}`, { daily: l.daily_orders ?? 0 })}</Badge></div>)}
                      </td>
                      <td className="td tabular-nums">{money(l.base_amount)}</td>
                      <td className="td"><button type="button" className="tabular-nums underline decoration-dotted text-success" onClick={() => setAdjFor(l)}>{money(l.additions)}</button></td>
                      <td className="td"><button type="button" className="tabular-nums underline decoration-dotted text-danger" onClick={() => setAdjFor(l)}>{money(l.deductions)}</button></td>
                      <td className="td tabular-nums font-semibold">{l.base_amount === null ? <span className="text-ink-3" title={t('payroll.netPending')}>—</span> : money(l.net_amount)}</td>
                      {(() => { const f = flags.data?.get(l.id); return (
                        <td className="td">
                          <button type="button" onClick={() => setStmtFor(l)} className="flex flex-wrap items-center gap-1 text-start" title={t('statement.admin.open')}>
                            {lineLocked(l) && <Badge tone={l.released_at ? 'success' : 'neutral'}>{l.released_at ? t('statement.admin.released') : t('statement.admin.notReleased')}</Badge>}
                            {lineLocked(l) && <Badge tone={l.transfer_status === 'transferred' ? 'success' : 'warning'}>{t(`statement.transfer.${l.transfer_status ?? 'not_transferred'}`)}</Badge>}
                            {!lineLocked(l) && <span className="text-sm text-brand-600 underline">{t('statement.admin.preview')}</span>}
                            <span className={clsx('inline-flex', f?.rider_signed_at ? 'text-success' : 'text-ink-3')} title={t('statement.sig.rider')}><PenLine className="size-4" /></span>
                            <span className={clsx('inline-flex', f?.admin_signed_at ? 'text-success' : 'text-ink-3')} title={t('statement.sig.admin')}><BadgeCheck className="size-4" /></span>
                            <Eye className="size-4 text-brand-600" />
                          </button>
                        </td>); })()}
                      <td className="td">{canEditLine && !l.approved_at ? <TextCell value={l.notes ?? ''} onSave={(v) => void saveLine(l.id, { notes: v || null })} /> : <span className="text-sm">{l.notes ?? ''}</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {uploading && <PayrollUploadModal period={period} riders={riders.data ?? []} lines={lines.data ?? []} onClose={() => setUploading(false)}
        onDone={async (msg) => { setUploading(false); await refresh(); if (canCalc) await calculate(); setInfo(msg); }} />}
      {deleting && <DeleteMonthModal period={period} onClose={() => setDeleting(false)} onDone={async () => { setDeleting(false); await qc.invalidateQueries({ queryKey: ['payroll-periods'] }); await qc.invalidateQueries({ queryKey: ['payroll-totals'] }); onBack(); }} />}
      {stmtFor && <StatementModal locked={locked || !!(lines.data?.find((l) => l.id === stmtFor.id) ?? stmtFor).approved_at} monthLocked={locked} line={lines.data?.find((l) => l.id === stmtFor.id) ?? stmtFor} onClose={() => setStmtFor(null)} onChanged={refresh} />}
      {adjFor && <AdjustmentsModal line={adjFor} rider={riderOf(adjFor.rider_id)} system={sysOf(adjFor.system_id)} editable={canEditLine && !adjFor.approved_at} onClose={() => setAdjFor(null)} onChanged={refresh} />}
    </>
  );
}

function PayrollUploadModal({ period, riders, lines, onClose, onDone }: { period: Period; riders: RiderLite[]; lines: Line[]; onClose: () => void; onDone: (msg: string) => void }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; headers: string[]; body: CellValue[][] } | null>(null);
  const [plan, setPlan] = useState<ColPlan[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const known = useMemo(() => new Set(riders.map((r) => r.rider_code)), [riders]);
  const rows = useMemo(() => (file ? readPayrollFile(file.body, plan, known) : []), [file, plan, known]);
  const approvedIds = useMemo(() => { const byId = new Map(riders.map((r) => [r.id, r.rider_code])); return new Set(lines.filter((l) => l.approved_at).map((l) => byId.get(l.rider_id))); }, [riders, lines]);
  const skipped = rows.filter((r) => !r.errors.length && approvedIds.has(r.rider_code)).length;
  const ok = rows.filter((r) => !r.errors.length && !approvedIds.has(r.rider_code));
  const hasRider = plan.some((p) => p.role === 'rider');

  const onFile = async (f: File) => {
    setError(null);
    try {
      const parsed = await parseFile(f);
      if (!parsed.headers.length || !parsed.body.length) throw new Error(t('import.emptyFile'));
      setFile({ name: f.name, ...parsed }); setPlan(planColumns(parsed.headers, parsed.body));
    } catch (e) { setError((e as Error).message); }
  };
  const setRole = (i: number, role: ColRole) => setPlan((ps) => ps.map((p) => (p.index === i ? { ...p, role, category: role === 'bonus' ? 'bonus' : p.category === 'bonus' ? p.header.trim() : p.category } : p.role === role && (role === 'rider' || role === 'orders') ? { ...p, role: 'ignore' } : p)));
  const setCategory = (i: number, category: string) => setPlan((ps) => ps.map((p) => (p.index === i ? { ...p, category } : p)));

  const apply = async () => {
    setBusy(true); setError(null);
    try {
      const { data: imp, error: eh } = await supabase.from('import_history').insert({
        kind: 'other', file_name: file!.name, status: 'validated', total_rows: rows.length,
        column_mapping: { payroll_month: period.month, columns: plan },
      }).select('id').single();
      if (eh) throw eh;
      const idByCode = new Map(riders.map((r) => [r.rider_code, r.id]));
      const lineByRider = new Map(lines.map((l) => [l.rider_id, l.id]));
      const hasOrders = plan.some((p) => p.role === 'orders');
      const hasDist = plan.some((p) => p.role === 'distance');
      // 1) make sure every rider in the file has a line, and store the uploaded orders
      const upserts = ok.map((r) => ({ period_id: period.id, rider_id: idByCode.get(r.rider_code)!, upload_import_id: imp.id, ...(hasOrders ? { orders_override: r.orders } : {}), ...(hasDist && r.distance !== null ? { avg_distance_km: r.distance } : {}) }));
      for (let i = 0; i < upserts.length; i += 500) {
        const { data, error } = await supabase.from('payroll_lines').upsert(upserts.slice(i, i + 500), { onConflict: 'period_id,rider_id' }).select('id,rider_id');
        if (error) throw error;
        data.forEach((d) => lineByRider.set(d.rider_id, d.id));
      }
      // 2) replace the amounts that came from a file before; manual entries stay
      const ids = ok.map((r) => lineByRider.get(idByCode.get(r.rider_code)!)!).filter(Boolean);
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await supabase.from('payroll_adjustments').delete().in('line_id', ids.slice(i, i + 200)).eq('source', 'file');
        if (error) throw error;
      }
      const adj = ok.flatMap((r) => r.adjustments.map((a) => ({ line_id: lineByRider.get(idByCode.get(r.rider_code)!)!, ...a, source: 'file', import_id: imp.id })));
      for (let i = 0; i < adj.length; i += 500) {
        const { error } = await supabase.from('payroll_adjustments').insert(adj.slice(i, i + 500));
        if (error) throw error;
      }
      await supabase.from('import_history').update({
        status: 'imported', imported_rows: ok.length, failed_rows: rows.length - ok.length - skipped, skipped_rows: skipped,
        errors: rows.filter((r) => r.errors.length).map((r) => ({ line: r.line, reason: r.errors.join(', ') })), completed_at: new Date().toISOString(),
      }).eq('id', imp.id);
      onDone(t('payroll.upload.done', { ok: ok.length, bad: rows.length - ok.length }));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Modal open wide onClose={onClose} title={t('payroll.upload.title')}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
        <Button loading={busy} disabled={!file || !hasRider || !ok.length} onClick={() => void apply()}>{t('payroll.upload.apply', { count: ok.length })}</Button></>}>
      <p className="text-sm text-ink-2 mb-4">{t('payroll.upload.hint')}</p>
      <input ref={input} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ''; }} />
      <Button variant="secondary" icon={<Upload className="size-4" />} onClick={() => input.current?.click()}>{file ? file.name : t('import.chooseFile')}</Button>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
      {file && (
        <>
          <h4 className="font-medium text-sm mt-5 mb-2">{t('payroll.upload.columns')}</h4>
          <div className="grid gap-2 sm:grid-cols-2">
            {plan.map((p) => (
              <div key={p.index} className="flex items-center gap-2 rounded-lg border border-line p-2">
                <span className="text-sm font-medium flex-1 truncate" title={p.header}>{p.header || `#${p.index + 1}`}</span>
                <select className="input h-8 w-36" value={p.role} onChange={(e) => setRole(p.index, e.target.value as ColRole)}>
                  {(['ignore', 'rider', 'orders', 'distance', 'bonus', 'deduction'] as const).map((r) => <option key={r} value={r}>{t(`payroll.upload.role.${r}`)}</option>)}
                </select>
                {p.role === 'deduction' && (
                  <select className="input h-8 w-36" value={p.category === 'car_rent' || p.category === 'fuel' ? p.category : 'other'}
                    onChange={(e) => setCategory(p.index, e.target.value === 'other' ? p.header.trim() : e.target.value)}>
                    <option value="car_rent">{t('payroll.cat.car_rent')}</option><option value="fuel">{t('payroll.cat.fuel')}</option><option value="other">{t('payroll.cat.other')}</option>
                  </select>
                )}
              </div>
            ))}
          </div>
          {!hasRider && <p className="text-xs text-danger mt-2">{t('payroll.upload.needRider')}</p>}
          <p className="text-sm mt-4">{t('payroll.upload.summary', { ok: ok.length, bad: rows.length - ok.length - skipped })}</p>
          {skipped > 0 && <p className="text-xs text-ink-2">{t('payroll.upload.skippedApproved', { count: skipped })}</p>}
          {ok.length > 0 && (
            <div className="mt-3 overflow-x-auto rounded-lg border border-line">
              <div className="text-xs text-ink-2 px-3 pt-2">{t('payroll.upload.previewTitle')}</div>
              <table className="w-full text-sm">
                <thead><tr><th className="th">{t('dash.table.riderId')}</th><th className="th">{t('payroll.orders')}</th><th className="th">{t('payroll.avgKm')}</th><th className="th">{t('payroll.additions')}</th><th className="th">{t('payroll.deductions')}</th></tr></thead>
                <tbody>
                  {ok.slice(0, 6).map((r) => {
                    const add = r.adjustments.filter((a) => a.kind === 'bonus').reduce((x, a) => x + a.amount, 0);
                    const ded = r.adjustments.filter((a) => a.kind === 'deduction').reduce((x, a) => x + a.amount, 0);
                    return <tr key={r.line}><td className="td tabular-nums" dir="ltr">{r.rider_code}</td><td className="td tabular-nums">{r.orders ?? '—'}</td><td className="td tabular-nums">{r.distance ?? '—'}</td>
                      <td className="td tabular-nums text-success">{money(add)}</td><td className="td tabular-nums text-danger">{money(ded)}</td></tr>;
                  })}
                </tbody>
              </table>
              <div className="text-xs text-ink-3 px-3 pb-2">{t('payroll.upload.previewHint')}</div>
            </div>
          )}
          {rows.some((r) => r.errors.length) && (
            <ul className="text-xs text-danger mt-1 max-h-24 overflow-auto">
              {rows.filter((r) => r.errors.length).slice(0, 30).map((r) => <li key={r.line}>#{r.line} {r.rider_code}: {r.errors.map((e) => t(`payroll.upload.err.${e}`)).join(', ')}</li>)}
            </ul>
          )}
          <p className="text-xs text-ink-3 mt-3">{t('payroll.upload.exemptNote')}</p>
        </>
      )}
    </Modal>
  );
}

function DeleteMonthModal({ period, onClose, onDone }: { period: Period; onClose: () => void; onDone: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const code = period.month.slice(0, 7);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setError(null);
    const { error: e } = await supabase.rpc('delete_payroll_month', { p_period: period.id, p_confirm: typed.trim() });
    setBusy(false);
    if (e) setError(e.message); else await onDone();
  };
  return (
    <Modal open onClose={onClose} title={t('payroll.del.title', { month: monthLabel(period.month, i18n.language) })}
      footer={<><Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
        <Button loading={busy} disabled={typed.trim() !== code} className="bg-danger hover:bg-danger/90" onClick={() => void run()}>{t('payroll.del.confirm')}</Button></>}>
      <Alert tone="warning">{t('payroll.del.warn')}</Alert>
      <label className="block mt-4"><span className="label">{t('payroll.del.type', { code: `\u2066${code}\u2069` })}</span>
        <input className="input" dir="ltr" placeholder={code} value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
    </Modal>
  );
}

function StatementModal({ line, locked, monthLocked, onClose, onChanged }: { line: Line; locked: boolean; monthLocked: boolean; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [note, setNote] = useState(line.transfer_note ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const after = async () => { await qc.invalidateQueries({ queryKey: ['payroll-statement', line.id] }); await onChanged(); };
  const call = async (key: string, fn: string, args: Record<string, unknown>) => {
    setBusy(key); setError(null);
    const { error: e } = await supabase.rpc(fn, args);
    setBusy(null);
    if (e) setError(e.message); else await after();
  };
  const transferred = line.transfer_status === 'transferred';
  return (
    <Modal open wide onClose={onClose} title={t('statement.title')} footer={<Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>}>
      {!locked && <div className="no-print mb-4"><Alert tone="info">{t('statement.admin.previewHint')}</Alert></div>}
      {locked && !monthLocked && can('payroll', 'approve') && !line.released_at && line.transfer_status !== 'transferred' && (
        <div className="no-print mb-3 flex justify-end">
          <Button size="sm" variant="ghost" loading={busy === 'unappr'} onClick={() => void call('unappr', 'approve_payroll_lines', { p_lines: [line.id], p_approve: false })}>{t('payroll.unapprove')}</Button>
        </div>
      )}
      {locked && <div className="no-print grid gap-3 sm:grid-cols-2 mb-5">
        <div className="rounded-xl border border-line p-3">
          <div className="text-sm font-semibold mb-1 flex items-center gap-1.5"><FileText className="size-4" />{t('statement.admin.visibility')}</div>
          <p className="text-xs text-ink-2 mb-2">{line.released_at ? t('statement.admin.releasedHint') : t('statement.admin.notReleasedHint')}</p>
          {can('payroll', 'approve') && (line.released_at
            ? <Button size="sm" variant="secondary" loading={busy === 'rel'} onClick={() => void call('rel', 'release_payroll_statements', { p_lines: [line.id], p_release: false })}>{t('statement.admin.takeBack')}</Button>
            : <Button size="sm" loading={busy === 'rel'} icon={<Send className="size-3.5" />} onClick={() => void call('rel', 'release_payroll_statements', { p_lines: [line.id], p_release: true })}>{t('statement.admin.release')}</Button>)}
        </div>
        <div className="rounded-xl border border-line p-3">
          <div className="text-sm font-semibold mb-1 flex items-center gap-1.5"><Banknote className="size-4" />{t('statement.admin.transfer')}</div>
          <p className="text-xs mb-2 flex items-center gap-1">{transferred && <CheckCircle2 className="size-3.5 text-success" />}{t(`statement.transfer.${line.transfer_status ?? 'not_transferred'}`)}</p>
          {can('payroll', 'edit') && (
            <div className="flex flex-wrap gap-2">
              <input className="input h-8 flex-1 min-w-32" placeholder={t('statement.admin.transferNote')} value={note} onChange={(e) => setNote(e.target.value)} />
              <Button size="sm" variant={transferred ? 'secondary' : 'primary'} loading={busy === 'tr'}
                onClick={() => void call('tr', 'set_payroll_transfer', { p_lines: [line.id], p_transferred: !transferred, p_note: transferred ? null : note })}>
                {transferred ? t('statement.admin.markNot') : t('statement.admin.markTransferred')}
              </Button>
            </div>
          )}
        </div>
      </div>}
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <Statement lineId={line.id} signAs={locked && can('payroll', 'approve') ? 'admin' : null} onSigned={() => void onChanged()} />
    </Modal>
  );
}

interface Adj { id: string; kind: 'bonus' | 'deduction'; category: string; label: string | null; amount: number; source: string; waived: boolean }
function AdjustmentsModal({ line, rider, system, editable, onClose, onChanged }: { line: Line; rider?: RiderLite; system?: SalarySystem; editable: boolean; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [kind, setKind] = useState<'bonus' | 'deduction'>('deduction');
  const [category, setCategory] = useState('car_rent');
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const adj = useQuery({ queryKey: ['payroll-adj', line.id], queryFn: async () => {
    const { data, error } = await supabase.from('payroll_adjustments').select('id,kind,category,label,amount,source,waived').eq('line_id', line.id).order('created_at');
    if (error) throw error; return (data as Adj[]).map((a) => ({ ...a, amount: Number(a.amount) }));
  } });
  const after = async () => { await qc.invalidateQueries({ queryKey: ['payroll-adj', line.id] }); await onChanged(); };
  const add = async () => {
    setError(null);
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) return setError(t('payroll.adj.amountInvalid'));
    const cat = kind === 'bonus' ? 'bonus' : category === 'other' ? (label.trim() || t('payroll.cat.other')) : category;
    const { error: e } = await supabase.from('payroll_adjustments').insert({ line_id: line.id, kind, category: cat, label: label.trim() || null, amount: Math.round(n * 100) / 100 });
    if (e) return setError(e.message);
    setAmount(''); setLabel(''); await after();
  };
  const remove = async (id: string) => { const { error: e } = await supabase.from('payroll_adjustments').delete().eq('id', id); if (e) setError(e.message); else await after(); };
  const catName = (c: string) => (c === 'car_rent' || c === 'fuel' || c === 'bonus' ? t(`payroll.cat.${c}`) : c);
  const exempt = system?.exempt_categories ?? [];

  return (
    <Modal open onClose={onClose} title={`${t('payroll.adj.title')}: ${rider?.rider_code ?? ''}`}
      footer={<Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>}>
      {system && exempt.length > 0 && <div className="mb-3"><Alert tone="info">{t('payroll.adj.exempt', { system: localized(system, i18n.language), cats: exempt.map(catName).join('، ') })}</Alert></div>}
      {adj.isLoading ? <Spinner /> : !adj.data?.length ? <p className="text-sm text-ink-3">{t('payroll.adj.none')}</p> : (
        <table className="w-full text-sm mb-4">
          <tbody>
            {adj.data.map((a) => (
              <tr key={a.id} className={clsx(a.waived && 'text-ink-3 line-through')}>
                <td className="td">{catName(a.category)}{a.label && a.label !== a.category && <span className="text-xs text-ink-3"> · {a.label}</span>}</td>
                <td className="td text-xs">{a.source === 'file' ? t('payroll.adj.fromFile') : t('payroll.adj.manual')}{a.waived && <> · <span className="no-underline">{t('payroll.adj.waived')}</span></>}</td>
                <td className={clsx('td tabular-nums text-end', a.kind === 'bonus' ? 'text-success' : 'text-danger')} dir="ltr">{a.kind === 'bonus' ? '+' : '−'}{money(a.amount)}</td>
                <td className="td text-end">{editable && <button type="button" aria-label={t('common.delete')} className="text-ink-3 hover:text-danger" onClick={() => void remove(a.id)}><Trash2 className="size-4" /></button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editable && (
        <div className="grid gap-2 sm:grid-cols-2 border-t border-line pt-4">
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as 'bonus' | 'deduction')}>
            <option value="deduction">{t('payroll.upload.role.deduction')}</option><option value="bonus">{t('payroll.upload.role.bonus')}</option>
          </select>
          {kind === 'deduction' ? (
            <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="car_rent">{t('payroll.cat.car_rent')}</option><option value="fuel">{t('payroll.cat.fuel')}</option><option value="other">{t('payroll.cat.other')}</option>
            </select>
          ) : <div />}
          <input className="input" placeholder={t('payroll.adj.label')} value={label} onChange={(e) => setLabel(e.target.value)} />
          <input className="input" type="number" min={0} step="0.01" dir="ltr" placeholder={t('payroll.amount')} value={amount} onChange={(e) => setAmount(e.target.value)} />
          <div className="sm:col-span-2"><Button icon={<Plus className="size-4" />} onClick={() => void add()}>{t('payroll.adj.add')}</Button></div>
        </div>
      )}
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
    </Modal>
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
