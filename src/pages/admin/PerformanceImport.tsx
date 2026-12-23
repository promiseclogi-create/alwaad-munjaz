import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileSpreadsheet, Upload, XCircle, AlertTriangle, RefreshCw, CalendarCheck, Package, Clock, X } from 'lucide-react';
import clsx from 'clsx';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { parseFile } from '../../lib/files';
import { iso } from '../../lib/dateRange';
import { localized } from '../../i18n';
import type { CellValue } from '../../lib/riderImport';
import {
  autoDetectPerf, buildPerfRows, detectKind, joinFiles, mergeStatus, requiredFields,
  type Existing, type JoinedRow, type MergeStatus, type PerfField, type PerfMapping, type PerfRow,
} from '../../lib/perfImport';
import { Alert, Badge, Button } from '../../components/ui';

type Platform = { id: string; code: string; name_ar: string; name_en: string };
type Result = { inserted: number; filled: number; unchanged: number; conflicts: number; replaced: number; failed: number };
type SlotKind = 'orders' | 'hours';
interface Slot { file: File; headers: string[]; body: CellValue[][]; mapping: PerfMapping }

const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return iso(d); };
const TODAY = iso(new Date());
const SLOT_FIELDS: Record<SlotKind, PerfField[]> = {
  orders: ['rider_code', 'orders_completed', 'orders_cancelled', 'work_date'],
  hours: ['rider_code', 'actual_hours', 'working_hours', 'work_date'],
};
const STATUS_TONE: Record<MergeStatus, 'success' | 'brand' | 'neutral' | 'warning'> = { new: 'success', fill: 'brand', same: 'neutral', conflict: 'warning' };

export default function PerformanceImport() {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [slots, setSlots] = useState<Record<SlotKind, Slot | null>>({ orders: null, hours: null });
  const [reportDate, setReportDate] = useState(yesterday);
  const [platformId, setPlatformId] = useState('');
  const [riderIds, setRiderIds] = useState<Map<string, string> | null>(null);
  const [existing, setExisting] = useState<Map<string, Existing>>(new Map());
  const [replace, setReplace] = useState(false);
  const [filter, setFilter] = useState<'all' | 'errors' | 'warnings' | 'conflicts'>('all');
  const [busy, setBusy] = useState<SlotKind | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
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
  const known = useMemo(() => new Set(riderIds?.keys() ?? []), [riderIds]);

  const parsedRows = (k: SlotKind, s: Slot | null, date: string): PerfRow[] | null =>
    s ? buildPerfRows(s.body, s.mapping, k, date || null, known) : null;
  const ordRows = useMemo(() => parsedRows('orders', slots.orders, reportDate), [slots.orders, reportDate, known]); // eslint-disable-line react-hooks/exhaustive-deps
  const hrsRows = useMemo(() => parsedRows('hours', slots.hours, reportDate), [slots.hours, reportDate, known]); // eslint-disable-line react-hooks/exhaustive-deps
  const joined = useMemo(() => joinFiles(ordRows, hrsRows), [ordRows, hrsRows]);
  const bad = [...(ordRows ?? []).filter((r) => r.errors.length).map((r) => ({ ...r, src: 'orders' as const })),
               ...(hrsRows ?? []).filter((r) => r.errors.length).map((r) => ({ ...r, src: 'hours' as const }))];

  const status = (r: JoinedRow) => mergeStatus(r, 'combined', existing.get(r.key));
  const counts = { new: 0, fill: 0, same: 0, conflict: 0 } as Record<MergeStatus, number>;
  joined.forEach((r) => { counts[status(r)]++; });
  const willWrite = counts.new + counts.fill + (replace ? counts.conflict : 0);
  const totals = { orders: joined.reduce((a, r) => a + (r.orders_completed ?? 0), 0), hours: joined.reduce((a, r) => a + (r.actual_hours ?? 0), 0) };
  const missing = (k: SlotKind) => (slots[k] ? requiredFields(k, !!reportDate).filter((f) => slots[k]!.mapping[f] === undefined) : []);
  const mappingOk = !missing('orders').length && !missing('hours').length;
  const anyFile = !!(slots.orders || slots.hours);
  const visibleJoined = joined.filter((r) => filter === 'all' || (filter === 'warnings' ? r.warnings.length > 0 : filter === 'conflicts' && status(r) === 'conflict'));

  // current values for the riders/days in the files, so the preview shows new / complete / same / different
  const loadExisting = async (rows: JoinedRow[], ids: Map<string, string>, platform: string) => {
    const dates = [...new Set(rows.map((r) => r.work_date))];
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
  const refresh = async (next: Record<SlotKind, Slot | null>, date: string, platform: string, ids: Map<string, string>) => {
    const k = new Set(ids.keys());
    const j = joinFiles(next.orders ? buildPerfRows(next.orders.body, next.orders.mapping, 'orders', date || null, k) : null,
                        next.hours ? buildPerfRows(next.hours.body, next.hours.mapping, 'hours', date || null, k) : null);
    try { setExisting(await loadExisting(j, ids, platform)); } catch (e) { setError((e as Error).message); }
  };

  const onFile = async (box: SlotKind, f: File) => {
    setError(null); setNote(null); setBusy(box); setDone(null); setReplace(false);
    try {
      const parsed = await parseFile(f);
      if (!parsed.headers.length || !parsed.body.length) throw new Error(t('import.emptyFile'));
      let ids = riderIds;
      if (!ids) {
        const { data: rs, error: e } = await supabase.from('riders').select('id,rider_code');
        if (e) throw e;
        ids = new Map(rs.map((r) => [r.rider_code as string, r.id as string]));
        setRiderIds(ids);
      }
      const m = autoDetectPerf(parsed.headers);
      const detected = detectKind(m);
      // put the file in the box that matches its columns, whichever box it was dropped on
      const target: SlotKind = detected === 'combined' ? box : detected;
      if (target !== box) setNote(t(`perfImport.movedTo.${target}`));
      const next = { ...slots, [target]: { file: f, headers: parsed.headers, body: parsed.body, mapping: m } };
      setSlots(next);
      await refresh(next, reportDate, effectivePlatform, ids);
    } catch (e) {
      setError((e as Error).message || t('import.parseError'));
    } finally { setBusy(null); }
  };
  const clearSlot = (k: SlotKind) => { const next = { ...slots, [k]: null }; setSlots(next); if (riderIds) void refresh(next, reportDate, effectivePlatform, riderIds); };
  const setMapping = (k: SlotKind, f: PerfField, v: number | undefined) => {
    const s = slots[k]; if (!s) return;
    const next = { ...slots, [k]: { ...s, mapping: { ...s.mapping, [f]: v } } };
    setSlots(next); if (riderIds) void refresh(next, reportDate, effectivePlatform, riderIds);
  };

  const runImport = async () => {
    if (!anyFile || !riderIds) return;
    setBusy('import'); setError(null); setNote(null);
    try {
      const files = (['orders', 'hours'] as const).filter((k) => slots[k]);
      const kind = files.length === 2 ? 'combined' : files[0];
      const { data: imp, error: e1 } = await supabase.from('import_history')
        .insert({
          kind: 'performance', file_name: files.map((k) => slots[k]!.file.name).join(' + '), status: 'validated',
          total_rows: (ordRows?.length ?? 0) + (hrsRows?.length ?? 0),
          column_mapping: { orders: slots.orders?.mapping ?? null, hours: slots.hours?.mapping ?? null, platform_id: effectivePlatform, report_date: reportDate },
        })
        .select('id').single();
      if (e1) throw e1;
      const paths: string[] = [];
      for (const k of files) {
        const path = `${imp.id}/${k}-${slots[k]!.file.name.replace(/[^\w.-]+/g, '_')}`;
        const { error: upErr } = await supabase.storage.from('imports').upload(path, slots[k]!.file);
        if (!upErr) paths.push(path);
      }

      const res: Result = { inserted: 0, filled: 0, unchanged: 0, conflicts: 0, replaced: 0, failed: 0 };
      const errors: { line?: number; file?: string; reason: string; rider?: string; date?: string }[] =
        bad.map((r) => ({ line: r.line, file: r.src, reason: r.errors.join(', ') }));
      const payload = joined.map((r) => ({
        rider_id: riderIds.get(r.rider_code)!, work_date: r.work_date,
        orders_completed: r.orders_completed, orders_cancelled: r.orders_cancelled, working_hours: r.working_hours, actual_hours: r.actual_hours,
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
      const written = res.inserted + res.filled + res.replaced;
      await supabase.from('import_history').update({
        status: written || res.unchanged ? 'imported' : 'failed', storage_path: paths.join(',') || null,
        imported_rows: written, skipped_rows: res.unchanged + res.conflicts, failed_rows: res.failed + bad.length,
        duplicate_rows: res.unchanged, errors, completed_at: new Date().toISOString(),
      }).eq('id', imp.id);
      setDone({ ...res, failed: res.failed + bad.length });
      setSlots({ orders: null, hours: null }); setExisting(new Map());
      await Promise.all([qc.invalidateQueries({ queryKey: ['import-history'] }), qc.invalidateQueries({ queryKey: ['perf'] })]);
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(null); }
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

      <div className="card p-5 mb-6">
        <h2 className="font-semibold">{t('perfImport.title')}</h2>
        <p className="text-sm text-ink-2 mt-1 mb-4 max-w-3xl">{t('perfImport.hint')}</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 mb-5">
          <label className="block">
            <span className="label">{t('perfImport.reportDate')} <span className="text-danger">*</span></span>
            <input type="date" className={clsx('input', !reportDate && 'border-danger')} value={reportDate} max={TODAY}
              onChange={(e) => { setReportDate(e.target.value); if (riderIds) void refresh(slots, e.target.value, effectivePlatform, riderIds); }} />
          </label>
          <label className="block">
            <span className="label">{t('perfImport.platform')} <span className="text-danger">*</span></span>
            <select className="input" value={effectivePlatform} onChange={(e) => { setPlatformId(e.target.value); if (riderIds) void refresh(slots, reportDate, e.target.value, riderIds); }}>
              {platforms.data?.map((p) => <option key={p.id} value={p.id}>{localized(p, i18n.language)}</option>)}
            </select>
          </label>
        </div>
        {note && <div className="mb-4 rounded-lg bg-brand-50 text-brand-700 text-sm px-3 py-2">{note}</div>}
        <div className="grid gap-4 md:grid-cols-2">
          {(['orders', 'hours'] as const).map((k) => (
            <UploadBox key={k} kind={k} slot={slots[k]} rows={k === 'orders' ? ordRows : hrsRows} missing={missing(k)}
              busy={busy === k} disabled={!canRun || busy !== null}
              onFile={(f) => void onFile(k, f)} onClear={() => clearSlot(k)} onMap={(f, v) => setMapping(k, f, v)} />
          ))}
        </div>
        {!canRun && <p className="text-xs text-danger mt-3">{t('perfImport.noPermission')}</p>}
      </div>

      {anyFile && (
        <>
          <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6 mb-4">
            {[
              { k: 'perfImport.ridersInFiles', v: joined.length, c: 'text-ink' },
              { k: 'perfImport.status.new', v: counts.new, c: 'text-success' },
              { k: 'perfImport.status.fill', v: counts.fill, c: 'text-brand-600' },
              { k: 'perfImport.status.same', v: counts.same, c: 'text-ink-2' },
              { k: 'perfImport.status.conflict', v: counts.conflict, c: counts.conflict ? 'text-warning' : 'text-ink-2' },
              { k: 'import.summary.errorsCount', v: bad.length, c: bad.length ? 'text-danger' : 'text-ink-2' },
            ].map((c) => <div key={c.k} className="card p-4"><div className="text-sm text-ink-2">{t(c.k)}</div><div className={clsx('text-2xl font-semibold tabular-nums', c.c)}>{c.v}</div></div>)}
          </div>
          <p className="text-sm text-ink-2 mb-6">
            {t('perfImport.totalOrders')}: <b className="tabular-nums">{slots.orders ? totals.orders.toLocaleString('en') : '—'}</b>{'   ·   '}
            {t('perfImport.totalHours')}: <b className="tabular-nums">{slots.hours ? totals.hours.toLocaleString('en', { maximumFractionDigits: 2 }) : '—'}</b>
          </p>

          <div className="card mb-6">
            <div className="flex flex-wrap gap-2 p-4 border-b border-line">
              {(['all', 'conflicts', 'warnings', 'errors'] as const).map((f) => (
                <Button key={f} size="sm" variant={filter === f ? 'primary' : 'secondary'} onClick={() => setFilter(f)}>
                  {f === 'conflicts' ? t('perfImport.status.conflict') : t(`import.filter.${f}`)}
                </Button>
              ))}
            </div>
            <div className="overflow-x-auto max-h-[460px]">
              {filter === 'errors' ? (
                <table className="w-full">
                  <thead className="sticky top-0"><tr>
                    <th className="th">{t('perfImport.file')}</th><th className="th">#</th><th className="th">{t('perfImport.fields.rider_code')}</th><th className="th">{t('common.status')}</th>
                  </tr></thead>
                  <tbody>
                    {bad.map((r) => (
                      <tr key={`${r.src}-${r.line}`} className="bg-danger-soft/40">
                        <td className="td">{t(`perfImport.kinds.${r.src}`)}</td>
                        <td className="td text-xs text-ink-3">{r.line}</td>
                        <td className="td tabular-nums" dir="ltr">{r.rider_code || '—'}</td>
                        <td className="td"><div className="flex flex-wrap gap-1">{r.errors.map((c) => <Badge key={c} tone="danger">{t(`perfImport.issues.${c}`)}</Badge>)}</div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="w-full">
                  <thead className="sticky top-0"><tr>
                    <th className="th">{t('perfImport.fields.rider_code')}</th><th className="th">{t('perfImport.fields.work_date')}</th>
                    <th className="th">{t('perfImport.fields.orders_completed')}</th><th className="th">{t('perfImport.fields.actual_hours')}</th><th className="th">{t('common.status')}</th>
                  </tr></thead>
                  <tbody>
                    {visibleJoined.slice(0, 500).map((r) => {
                      const st = status(r); const cur = existing.get(r.key);
                      const cell = (f: 'orders_completed' | 'actual_hours') => {
                        const v = r[f]; const old = cur?.[f];
                        return <>{v ?? '—'}{st === 'conflict' && old != null && v != null && Number(old) !== v && <span className="text-xs text-ink-3"> ({t('perfImport.was')} {old})</span>}</>;
                      };
                      return (
                        <tr key={r.key} className={clsx(st === 'conflict' && 'bg-warning-soft/40')}>
                          <td className="td tabular-nums" dir="ltr">{r.rider_code}</td>
                          <td className="td tabular-nums" dir="ltr">{r.work_date}</td>
                          <td className="td tabular-nums">{cell('orders_completed')}</td>
                          <td className="td tabular-nums">{cell('actual_hours')}</td>
                          <td className="td"><div className="flex flex-wrap gap-1">
                            <Badge tone={STATUS_TONE[st]}>{t(`perfImport.status.${st}`)}</Badge>
                            {r.warnings.map((c) => <Badge key={c} tone="warning">{t(`perfImport.issues.${c}`)}</Badge>)}
                          </div></td>
                        </tr>
                      );
                    })}
                    {!visibleJoined.length && <tr><td colSpan={5} className="td text-center text-ink-3">{t('common.noResults')}</td></tr>}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          <div className="card p-5 flex flex-wrap items-center justify-between gap-4 mb-6">
            <div className="space-y-2">
              <p className="text-sm text-ink-2 max-w-xl">{t('perfImport.confirmHint', { count: willWrite })}</p>
              {(!slots.orders || !slots.hours) && <p className="text-sm text-warning">{t(slots.orders ? 'perfImport.onlyOrders' : 'perfImport.onlyHours')}</p>}
              {counts.conflict > 0 && (
                <label className={clsx('flex items-center gap-2 text-sm', !canReplace && 'opacity-50')}>
                  <input type="checkbox" checked={replace} disabled={!canReplace} onChange={(e) => setReplace(e.target.checked)} />
                  {t('perfImport.replace', { count: counts.conflict })}
                </label>
              )}
              {!mappingOk && <p className="text-xs text-danger">{t('import.mapRequired')}</p>}
            </div>
            <Button loading={busy === 'import'} disabled={!canRun || !mappingOk || !willWrite || !effectivePlatform || !reportDate || busy !== null} onClick={() => void runImport()}>
              {t('perfImport.confirm', { count: willWrite })}
            </Button>
          </div>
        </>
      )}
    </>
  );
}

function UploadBox({ kind, slot, rows, missing, busy, disabled, onFile, onClear, onMap }: {
  kind: SlotKind; slot: Slot | null; rows: PerfRow[] | null; missing: PerfField[]; busy: boolean; disabled: boolean;
  onFile: (f: File) => void; onClear: () => void; onMap: (f: PerfField, v: number | undefined) => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [showMap, setShowMap] = useState(false);
  const Icon = kind === 'orders' ? Package : Clock;
  const ok = rows?.filter((r) => !r.errors.length).length ?? 0;
  const errs = (rows?.length ?? 0) - ok;
  return (
    <div className={clsx('rounded-xl border-2 p-5', slot ? 'border-line bg-surface-card' : 'border-dashed border-line-strong bg-surface-muted/40')}>
      <div className="flex items-start gap-3">
        <div className="size-10 shrink-0 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center"><Icon className="size-5" /></div>
        <div className="flex-1 min-w-0">
          <div className="font-semibold">{t(`perfImport.kinds.${kind}`)}</div>
          <div className="text-xs text-ink-3">{t(`perfImport.boxHint.${kind}`)}</div>
        </div>
        {slot && <button type="button" className="text-ink-3 hover:text-danger" aria-label={t('common.cancel')} onClick={onClear}><X className="size-4" /></button>}
      </div>
      <input ref={input} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ''; }} />
      {!slot ? (
        <div className="mt-4">
          <Button variant="secondary" loading={busy} disabled={disabled} icon={<Upload className="size-4" />} onClick={() => input.current?.click()}>{t('import.chooseFile')}</Button>
        </div>
      ) : (
        <div className="mt-4 space-y-2">
          <div className="flex items-center gap-2 text-sm"><FileSpreadsheet className="size-4 text-ink-3" /><span className="truncate">{slot.file.name}</span></div>
          <div className="flex flex-wrap gap-2 text-sm">
            <Badge tone="success">{t('perfImport.rowsOk', { count: ok })}</Badge>
            {errs > 0 && <Badge tone="danger">{t('perfImport.rowsBad', { count: errs })}</Badge>}
          </div>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="text-xs text-brand-700 underline" onClick={() => setShowMap((v) => !v)}>{t('perfImport.columns')}</button>
            <button type="button" className="text-xs text-brand-700 underline" disabled={disabled} onClick={() => input.current?.click()}>{t('perfImport.changeFile')}</button>
          </div>
          {(showMap || missing.length > 0) && (
            <div className="grid gap-2 sm:grid-cols-2 pt-2">
              {SLOT_FIELDS[kind].map((f) => (
                <label key={f} className="block">
                  <span className="label">{t(`perfImport.fields.${f}`)}{missing.includes(f) && <span className="text-danger"> *</span>}</span>
                  <select className={clsx('input', missing.includes(f) && 'border-danger')} value={slot.mapping[f] ?? ''}
                    onChange={(e) => onMap(f, e.target.value === '' ? undefined : Number(e.target.value))}>
                    <option value="">{t('import.notInFile')}</option>
                    {slot.headers.map((h, i) => <option key={i} value={i}>{h || `#${i + 1}`}</option>)}
                  </select>
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
