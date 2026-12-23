import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileSpreadsheet, Upload, XCircle, AlertTriangle, RefreshCw, CalendarCheck } from 'lucide-react';
import clsx from 'clsx';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { parseFile } from '../../lib/files';
import { iso } from '../../lib/dateRange';
import { localized } from '../../i18n';
import type { CellValue } from '../../lib/riderImport';
import {
  PERF_FIELDS, autoDetectPerf, buildPerfRows, detectKind, mergeStatus, requiredFields,
  type Existing, type MergeStatus, type PerfField, type PerfKind, type PerfMapping, type PerfRow,
} from '../../lib/perfImport';
import { Alert, Badge, Button } from '../../components/ui';

type Platform = { id: string; code: string; name_ar: string; name_en: string };
type Result = { inserted: number; filled: number; unchanged: number; conflicts: number; replaced: number; failed: number };

const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return iso(d); };
const TODAY = iso(new Date());
const KIND_FIELDS: Record<PerfKind, PerfField[]> = {
  orders: ['work_date', 'rider_code', 'orders_completed', 'orders_cancelled'],
  hours: ['work_date', 'rider_code', 'actual_hours', 'working_hours'],
  combined: PERF_FIELDS.map((f) => f.key),
};
const STATUS_TONE: Record<MergeStatus, 'success' | 'brand' | 'neutral' | 'warning'> = { new: 'success', fill: 'brand', same: 'neutral', conflict: 'warning' };

export default function PerformanceImport() {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [body, setBody] = useState<CellValue[][]>([]);
  const [mapping, setMapping] = useState<PerfMapping>({});
  const [kind, setKind] = useState<PerfKind>('orders');
  const [reportDate, setReportDate] = useState(yesterday);
  const [platformId, setPlatformId] = useState('');
  const [riderIds, setRiderIds] = useState<Map<string, string>>(new Map());
  const [existing, setExisting] = useState<Map<string, Existing>>(new Map());
  const [replace, setReplace] = useState(false);
  const [filter, setFilter] = useState<'all' | 'errors' | 'warnings' | 'conflicts'>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Result | null>(null);

  const platforms = useQuery({
    queryKey: ['platforms'],
    queryFn: async () => {
      const { data, error } = await supabase.from('delivery_platforms').select('id,code,name_ar,name_en').eq('is_active', true).order('name_en');
      if (error) throw error;
      return data as Platform[];
    },
  });
  const effectivePlatform = platformId || platforms.data?.[0]?.id || '';
  const coverage = useQuery({
    queryKey: ['perf', 'coverage', effectivePlatform],
    enabled: !!effectivePlatform,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('performance_coverage', { p_platform: effectivePlatform });
      if (error) throw error;
      return (data?.[0] ?? { last_orders_date: null, last_hours_date: null }) as { last_orders_date: string | null; last_hours_date: string | null };
    },
  });
  const canRun = can('data_import', 'create') && can('orders', 'create');
  const canReplace = can('orders', 'edit');
  const dateFromFile = mapping.work_date !== undefined;

  const rows: PerfRow[] = useMemo(
    () => buildPerfRows(body, mapping, kind, reportDate || null, new Set(riderIds.keys())),
    [body, mapping, kind, reportDate, riderIds]);
  const status = (r: PerfRow) => mergeStatus(r, kind, existing.get(`${r.rider_code}|${r.work_date}`));
  const ready = rows.filter((r) => !r.errors.length);
  const counts = { new: 0, fill: 0, same: 0, conflict: 0 } as Record<MergeStatus, number>;
  ready.forEach((r) => { counts[status(r)]++; });
  const willWrite = counts.new + counts.fill + (replace ? counts.conflict : 0);
  const totals = { orders: ready.reduce((a, r) => a + (r.orders_completed ?? 0), 0), hours: ready.reduce((a, r) => a + (r.actual_hours ?? 0), 0) };
  const missingRequired = requiredFields(kind, !!reportDate).filter((f) => mapping[f] === undefined);
  const visible = rows.filter((r) => filter === 'all'
    || (filter === 'errors' ? r.errors.length > 0
      : filter === 'warnings' ? r.warnings.length > 0 && !r.errors.length
        : !r.errors.length && status(r) === 'conflict'));
  const cols = KIND_FIELDS[kind];

  // current values for the riders/days in the file, so the preview shows new / fill / same / conflict
  const loadExisting = async (rs: PerfRow[], ids: Map<string, string>, platform: string) => {
    const dates = [...new Set(rs.map((r) => r.work_date).filter(Boolean) as string[])];
    const out = new Map<string, Existing>();
    if (!dates.length || !platform) return out;
    const from = dates.reduce((a, b) => (a < b ? a : b)); const to = dates.reduce((a, b) => (a > b ? a : b));
    const byId = new Map([...ids].map(([code, id]) => [id, code]));
    for (let page = 0; ; page++) {
      const { data, error: e } = await supabase.from('rider_performance')
        .select('rider_id,work_date,orders_completed,orders_cancelled,working_hours,actual_hours')
        .eq('platform_id', platform).gte('work_date', from).lte('work_date', to).range(page * 1000, page * 1000 + 999);
      if (e) throw e;
      data.forEach((d) => out.set(`${byId.get(d.rider_id)}|${d.work_date}`, {
        orders_completed: d.orders_completed, orders_cancelled: d.orders_cancelled,
        working_hours: d.working_hours === null ? null : Number(d.working_hours), actual_hours: d.actual_hours === null ? null : Number(d.actual_hours),
      }));
      if (data.length < 1000) break;
    }
    return out;
  };
  const refreshExisting = async (k: PerfKind, date: string, platform: string, m = mapping, b = body, ids = riderIds) => {
    if (!b.length) return;
    try { setExisting(await loadExisting(buildPerfRows(b, m, k, date || null, new Set(ids.keys())), ids, platform)); }
    catch (e) { setError((e as Error).message); }
  };

  const onFile = async (f: File) => {
    setError(null); setBusy(true); setDone(null); setReplace(false); setFilter('all');
    try {
      const parsed = await parseFile(f);
      if (!parsed.headers.length || !parsed.body.length) throw new Error(t('import.emptyFile'));
      const { data: rs, error: e } = await supabase.from('riders').select('id,rider_code');
      if (e) throw e;
      const ids = new Map(rs.map((r) => [r.rider_code as string, r.id as string]));
      const m = autoDetectPerf(parsed.headers);
      const k = detectKind(m);
      setFile(f); setHeaders(parsed.headers); setBody(parsed.body); setMapping(m); setKind(k); setRiderIds(ids);
      await refreshExisting(k, reportDate, effectivePlatform, m, parsed.body, ids);
    } catch (e) {
      setError((e as Error).message || t('import.parseError'));
    } finally { setBusy(false); }
  };

  const reset = () => { setFile(null); setBody([]); setHeaders([]); setExisting(new Map()); };

  const runImport = async () => {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const { data: imp, error: e1 } = await supabase.from('import_history')
        .insert({
          kind: 'performance', file_name: file.name, status: 'validated', total_rows: rows.length,
          column_mapping: { ...mapping, file_kind: kind, platform_id: effectivePlatform, report_date: dateFromFile ? null : reportDate },
        })
        .select('id').single();
      if (e1) throw e1;
      const path = `${imp.id}/${file.name.replace(/[^\w.-]+/g, '_')}`;
      const { error: upErr } = await supabase.storage.from('imports').upload(path, file);

      const res: Result = { inserted: 0, filled: 0, unchanged: 0, conflicts: 0, replaced: 0, failed: 0 };
      const errors: { line?: number; reason: string; rider?: string; date?: string }[] =
        rows.filter((r) => r.errors.length).map((r) => ({ line: r.line, reason: r.errors.join(', ') }));
      const payload = ready.map((r) => ({
        rider_id: riderIds.get(r.rider_code)!, work_date: r.work_date!,
        orders_completed: r.orders_completed, orders_cancelled: r.orders_cancelled,
        working_hours: r.working_hours, actual_hours: r.actual_hours,
      }));
      const codeById = new Map([...riderIds].map(([c, id]) => [id, c]));
      for (let i = 0; i < payload.length; i += 500) {
        const chunk = payload.slice(i, i + 500);
        const { data, error: e } = await supabase.rpc('import_performance', {
          p_kind: kind, p_platform: effectivePlatform, p_import: imp.id, p_rows: chunk, p_replace: replace,
        });
        if (e) { res.failed += chunk.length; errors.push({ reason: e.message }); continue; }
        const d = data as Result & { conflict_rows: { rider_id: string; work_date: string }[] };
        res.inserted += d.inserted; res.filled += d.filled; res.unchanged += d.unchanged; res.conflicts += d.conflicts; res.replaced += d.replaced;
        d.conflict_rows.forEach((c) => errors.push({ reason: 'conflict_not_replaced', rider: codeById.get(c.rider_id), date: c.work_date }));
      }
      const hardErrors = rows.length - ready.length;
      const written = res.inserted + res.filled + res.replaced;
      await supabase.from('import_history').update({
        status: written || res.unchanged ? 'imported' : 'failed', storage_path: upErr ? null : path,
        imported_rows: written, skipped_rows: res.unchanged + res.conflicts, failed_rows: res.failed + hardErrors,
        duplicate_rows: res.unchanged, errors, completed_at: new Date().toISOString(),
      }).eq('id', imp.id);
      setDone({ ...res, failed: res.failed + hardErrors });
      reset();
      await Promise.all([qc.invalidateQueries({ queryKey: ['import-history'] }), qc.invalidateQueries({ queryKey: ['perf'] })]);
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  const fmtDate = (d: string | null | undefined) => d ?? t('perfImport.coverage.none');

  return (
    <>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}

      <div className="card p-4 mb-6 flex flex-wrap items-center gap-x-8 gap-y-2 text-sm">
        <span className="flex items-center gap-2 font-medium"><CalendarCheck className="size-4 text-brand-600" />{t('perfImport.coverage.title')}</span>
        <span>{t('perfImport.coverage.orders')}: <bdi dir="ltr" className="font-semibold tabular-nums">{fmtDate(coverage.data?.last_orders_date)}</bdi></span>
        <span>{t('perfImport.coverage.hours')}: <bdi dir="ltr" className="font-semibold tabular-nums">{fmtDate(coverage.data?.last_hours_date)}</bdi></span>
      </div>

      {done && (
        <div className="card p-5 mb-6">
          <h2 className="font-semibold mb-3">{t('import.resultTitle')}</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { k: 'perfImport.result.inserted', v: done.inserted, icon: <CheckCircle2 className="size-5 text-success" /> },
              { k: 'perfImport.result.filled', v: done.filled + done.replaced, icon: <RefreshCw className="size-5 text-brand-600" /> },
              { k: 'perfImport.result.skipped', v: done.unchanged + done.conflicts, icon: <AlertTriangle className="size-5 text-warning" /> },
              { k: 'import.result.failed', v: done.failed, icon: <XCircle className="size-5 text-danger" /> },
            ].map((c) => (
              <div key={c.k} className="rounded-lg border border-line p-4 flex items-center gap-3">{c.icon}<div><div className="text-xs text-ink-2">{t(c.k)}</div><div className="text-xl font-semibold">{c.v}</div></div></div>
            ))}
          </div>
          {done.conflicts > 0 && <p className="text-sm text-warning mt-3">{t('perfImport.result.conflictsNote', { count: done.conflicts })}</p>}
        </div>
      )}

      {!file ? (
        <div className="card p-8 mb-6">
          <div className="flex flex-col items-center text-center gap-3">
            <div className="size-14 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center"><FileSpreadsheet className="size-7" /></div>
            <h2 className="font-semibold">{t('perfImport.title')}</h2>
            <p className="text-sm text-ink-2 max-w-xl">{t('perfImport.hint')}</p>
            <input ref={fileInput} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ''; }} />
            <Button loading={busy} icon={<Upload className="size-4" />} disabled={!canRun} onClick={() => fileInput.current?.click()}>{t('import.chooseFile')}</Button>
            {!canRun && <p className="text-xs text-danger">{t('perfImport.noPermission')}</p>}
          </div>
        </div>
      ) : (
        <>
          <div className="card p-5 mb-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <h2 className="font-semibold">{t('import.mapping')} <span className="text-ink-2 font-normal text-sm">· {file.name}</span></h2>
              <Button variant="ghost" onClick={reset}>{t('common.cancel')}</Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 mb-4">
              <label className="block">
                <span className="label">{t('perfImport.fileKind')} <span className="text-danger">*</span></span>
                <select className="input" value={kind} onChange={(e) => { const k = e.target.value as PerfKind; setKind(k); void refreshExisting(k, reportDate, effectivePlatform); }}>
                  {(['orders', 'hours', 'combined'] as const).map((k) => <option key={k} value={k}>{t(`perfImport.kinds.${k}`)}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="label">{t('perfImport.reportDate')}{!dateFromFile && <span className="text-danger"> *</span>}</span>
                <input type="date" className={clsx('input', !dateFromFile && !reportDate && 'border-danger')} value={reportDate} max={TODAY}
                  onChange={(e) => { setReportDate(e.target.value); void refreshExisting(kind, e.target.value, effectivePlatform); }} />
                <span className="text-xs text-ink-3">{dateFromFile ? t('perfImport.reportDateFallback') : t('perfImport.reportDateHint')}</span>
              </label>
              <label className="block">
                <span className="label">{t('perfImport.platform')} <span className="text-danger">*</span></span>
                <select className="input" value={effectivePlatform} onChange={(e) => { setPlatformId(e.target.value); void refreshExisting(kind, reportDate, e.target.value); }}>
                  {platforms.data?.map((p) => <option key={p.id} value={p.id}>{localized(p, i18n.language)}</option>)}
                </select>
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {cols.map((key) => {
                const req = requiredFields(kind, !!reportDate).includes(key);
                return (
                  <label key={key} className="block">
                    <span className="label">{t(`perfImport.fields.${key}`)}{req && <span className="text-danger"> *</span>}</span>
                    <select className={clsx('input', req && mapping[key] === undefined && 'border-danger')} value={mapping[key] ?? ''}
                      onChange={(e) => setMapping((m) => ({ ...m, [key]: e.target.value === '' ? undefined : Number(e.target.value) }))}>
                      <option value="">{t('import.notInFile')}</option>
                      {headers.map((h, i) => <option key={i} value={i}>{h || `#${i + 1}`}</option>)}
                    </select>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6 mb-6">
            {[
              { k: 'import.summary.total', v: rows.length, c: 'text-ink' },
              { k: 'perfImport.status.new', v: counts.new, c: 'text-success' },
              { k: 'perfImport.status.fill', v: counts.fill, c: 'text-brand-600' },
              { k: 'perfImport.status.same', v: counts.same, c: 'text-ink-2' },
              { k: 'perfImport.status.conflict', v: counts.conflict, c: counts.conflict ? 'text-warning' : 'text-ink-2' },
              { k: 'import.summary.errorsCount', v: rows.length - ready.length, c: 'text-danger' },
            ].map((c) => <div key={c.k} className="card p-4"><div className="text-sm text-ink-2">{t(c.k)}</div><div className={clsx('text-2xl font-semibold tabular-nums', c.c)}>{c.v}</div></div>)}
          </div>
          <p className="text-sm text-ink-2 mb-6">
            {kind !== 'hours' && <>{t('perfImport.totalOrders')}: <b className="tabular-nums">{totals.orders.toLocaleString('en')}</b>{'  ·  '}</>}
            {kind !== 'orders' && <>{t('perfImport.totalHours')}: <b className="tabular-nums">{totals.hours.toLocaleString('en', { maximumFractionDigits: 1 })}</b></>}
          </p>

          <div className="card mb-6">
            <div className="flex flex-wrap gap-2 p-4 border-b border-line">
              {(['all', 'conflicts', 'warnings', 'errors'] as const).map((f) => (
                <Button key={f} size="sm" variant={filter === f ? 'primary' : 'secondary'} onClick={() => setFilter(f)}>
                  {f === 'conflicts' ? t('perfImport.status.conflict') : t(`import.filter.${f}`)}
                </Button>
              ))}
            </div>
            <div className="overflow-x-auto max-h-[420px]">
              <table className="w-full">
                <thead className="sticky top-0"><tr>
                  <th className="th">#</th>{cols.map((k) => <th key={k} className="th">{t(`perfImport.fields.${k}`)}</th>)}<th className="th">{t('common.status')}</th>
                </tr></thead>
                <tbody>
                  {visible.slice(0, 500).map((r) => {
                    const st = r.errors.length ? null : status(r);
                    const cur = existing.get(`${r.rider_code}|${r.work_date}`);
                    const cell = (k: PerfField) => {
                      if (k === 'work_date') return r.work_date ?? '—';
                      if (k === 'rider_code') return r.rider_code || '—';
                      const v = r[k]; const old = cur?.[k];
                      return <>{v ?? '—'}{st === 'conflict' && old !== null && old !== undefined && Number(old) !== v && <span className="text-xs text-ink-3"> ({t('perfImport.was')} {old})</span>}</>;
                    };
                    return (
                      <tr key={r.line} className={clsx(r.errors.length ? 'bg-danger-soft/40' : st === 'conflict' ? 'bg-warning-soft/40' : '')}>
                        <td className="td text-xs text-ink-3">{r.lines.join(', ')}</td>
                        {cols.map((k) => <td key={k} className="td tabular-nums" dir={k === 'work_date' || k === 'rider_code' ? 'ltr' : undefined}>{cell(k)}</td>)}
                        <td className="td"><div className="flex flex-wrap gap-1">
                          {st && <Badge tone={STATUS_TONE[st]}>{t(`perfImport.status.${st}`)}</Badge>}
                          {r.errors.map((c) => <Badge key={c} tone="danger">{t(`perfImport.issues.${c}`)}</Badge>)}
                          {r.warnings.map((c) => <Badge key={c} tone="warning">{t(`perfImport.issues.${c}`)}</Badge>)}
                        </div></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {visible.length > 500 && <p className="p-3 text-xs text-ink-3">{t('perfImport.showingFirst', { count: visible.length })}</p>}
            </div>
          </div>

          <div className="card p-5 flex flex-wrap items-center justify-between gap-4 mb-6">
            <div className="space-y-2">
              <p className="text-sm text-ink-2 max-w-xl">{t('perfImport.confirmHint', { count: willWrite })}</p>
              {counts.conflict > 0 && (
                <label className={clsx('flex items-center gap-2 text-sm', !canReplace && 'opacity-50')}>
                  <input type="checkbox" checked={replace} disabled={!canReplace} onChange={(e) => setReplace(e.target.checked)} />
                  {t('perfImport.replace', { count: counts.conflict })}
                </label>
              )}
              {missingRequired.length > 0 && <p className="text-xs text-danger">{t('import.mapRequired')}</p>}
            </div>
            <Button loading={busy} disabled={!canRun || missingRequired.length > 0 || !willWrite || !effectivePlatform} onClick={() => void runImport()}>
              {t('perfImport.confirm', { count: willWrite })}
            </Button>
          </div>
        </>
      )}
    </>
  );
}
