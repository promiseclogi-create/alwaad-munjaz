import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileSpreadsheet, Upload, XCircle, AlertTriangle } from 'lucide-react';
import clsx from 'clsx';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { parseFile } from '../../lib/files';
import { localized } from '../../i18n';
import type { CellValue } from '../../lib/riderImport';
import { PERF_FIELDS, autoDetectPerf, buildPerfRows, type PerfField, type PerfMapping, type PerfRow } from '../../lib/perfImport';
import { Alert, Badge, Button } from '../../components/ui';

type Platform = { id: string; code: string; name_ar: string; name_en: string };

export default function PerformanceImport() {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [body, setBody] = useState<CellValue[][]>([]);
  const [mapping, setMapping] = useState<PerfMapping>({});
  const [platformId, setPlatformId] = useState('');
  const [riderIds, setRiderIds] = useState<Map<string, string>>(new Map());
  const [existing, setExisting] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<'all' | 'errors' | 'warnings'>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ inserted: number; skipped: number; failed: number } | null>(null);

  const platforms = useQuery({
    queryKey: ['platforms'],
    queryFn: async () => {
      const { data, error } = await supabase.from('delivery_platforms').select('id,code,name_ar,name_en').eq('is_active', true).order('name_en');
      if (error) throw error;
      return data as Platform[];
    },
  });
  const effectivePlatform = platformId || platforms.data?.[0]?.id || '';
  const canRun = can('data_import', 'create') && can('orders', 'create');

  const rows: PerfRow[] = useMemo(
    () => buildPerfRows(body, mapping, new Set(riderIds.keys()), existing),
    [body, mapping, riderIds, existing]);
  const ready = rows.filter((r) => !r.errors.length);
  const sum = { total: rows.length, ready: ready.length, warn: ready.filter((r) => r.warnings.length).length, errors: rows.length - ready.length };
  const totals = { orders: ready.reduce((a, r) => a + r.orders_completed, 0), hours: ready.reduce((a, r) => a + (r.actual_hours ?? 0), 0) };
  const missingRequired = PERF_FIELDS.filter((f) => f.required && mapping[f.key] === undefined);
  const visible = rows.filter((r) => filter === 'all' || (filter === 'errors' ? r.errors.length : r.warnings.length && !r.errors.length));

  // existing (rider, date) pairs for this platform, so nothing is overwritten
  const loadExisting = async (rs: PerfRow[], ids: Map<string, string>, platform: string) => {
    const dates = rs.map((r) => r.work_date).filter(Boolean) as string[];
    if (!dates.length || !platform) return new Set<string>();
    const from = dates.reduce((a, b) => (a < b ? a : b)); const to = dates.reduce((a, b) => (a > b ? a : b));
    const byId = new Map([...ids].map(([code, id]) => [id, code]));
    const out = new Set<string>();
    for (let page = 0; ; page++) {
      const { data, error: e } = await supabase.from('rider_performance').select('rider_id,work_date')
        .eq('platform_id', platform).gte('work_date', from).lte('work_date', to).range(page * 1000, page * 1000 + 999);
      if (e) throw e;
      data.forEach((d) => out.add(`${byId.get(d.rider_id)}|${d.work_date}`));
      if (data.length < 1000) break;
    }
    return out;
  };

  const onFile = async (f: File) => {
    setError(null); setBusy(true); setDone(null);
    try {
      const parsed = await parseFile(f);
      if (!parsed.headers.length || !parsed.body.length) throw new Error(t('import.emptyFile'));
      const { data: rs, error: e } = await supabase.from('riders').select('id,rider_code');
      if (e) throw e;
      const ids = new Map(rs.map((r) => [r.rider_code as string, r.id as string]));
      const m = autoDetectPerf(parsed.headers);
      const prelim = buildPerfRows(parsed.body, m, new Set(ids.keys()), new Set());
      setExisting(await loadExisting(prelim, ids, effectivePlatform));
      setFile(f); setHeaders(parsed.headers); setBody(parsed.body); setMapping(m); setRiderIds(ids);
    } catch (e) {
      setError((e as Error).message || t('import.parseError'));
    } finally { setBusy(false); }
  };

  const changePlatform = async (id: string) => {
    setPlatformId(id);
    if (body.length) setExisting(await loadExisting(rows, riderIds, id));
  };

  const runImport = async () => {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const { data: imp, error: e1 } = await supabase.from('import_history')
        .insert({ kind: 'performance', file_name: file.name, status: 'validated', column_mapping: { ...mapping, platform_id: effectivePlatform }, total_rows: rows.length })
        .select('id').single();
      if (e1) throw e1;
      const path = `${imp.id}/${file.name.replace(/[^\w.-]+/g, '_')}`;
      const { error: upErr } = await supabase.storage.from('imports').upload(path, file);

      let inserted = 0; let failed = 0;
      const payload = ready.map((r) => ({
        rider_id: riderIds.get(r.rider_code)!, platform_id: effectivePlatform, work_date: r.work_date!,
        orders_completed: r.orders_completed, orders_cancelled: r.orders_cancelled,
        working_hours: r.working_hours, actual_hours: r.actual_hours, import_id: imp.id,
      }));
      const errors: { line?: number; reason: string }[] = rows.filter((r) => r.errors.length).map((r) => ({ line: r.line, reason: r.errors.join(', ') }));
      for (let i = 0; i < payload.length; i += 500) {
        const chunk = payload.slice(i, i + 500);
        // ignoreDuplicates = ON CONFLICT DO NOTHING: existing days are never overwritten
        const { data, error: e } = await supabase.from('rider_performance')
          .upsert(chunk, { onConflict: 'rider_id,platform_id,work_date', ignoreDuplicates: true }).select('id');
        if (e) { failed += chunk.length; errors.push({ reason: e.message }); continue; }
        inserted += data.length;
      }
      const isDup = (r: PerfRow) => r.errors.includes('already_exists') || r.errors.includes('duplicate_in_file');
      const dupRows = rows.filter((r) => r.errors.length && isDup(r)).length;
      const hardErrors = rows.filter((r) => r.errors.length && !isDup(r)).length;
      // rows that hit an existing day at insert time are skipped, not failed
      const skipped = dupRows + (payload.length - inserted - failed);
      await supabase.from('import_history').update({
        status: inserted ? 'imported' : 'failed', storage_path: upErr ? null : path,
        imported_rows: inserted, skipped_rows: skipped, failed_rows: failed + hardErrors,
        duplicate_rows: skipped, errors, completed_at: new Date().toISOString(),
      }).eq('id', imp.id);
      setDone({ inserted, skipped, failed: failed + hardErrors });
      setFile(null); setBody([]); setHeaders([]);
      await Promise.all([qc.invalidateQueries({ queryKey: ['import-history'] }), qc.invalidateQueries({ queryKey: ['perf'] })]);
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  return (
    <>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {done && (
        <div className="card p-5 mb-6">
          <h2 className="font-semibold mb-3">{t('import.resultTitle')}</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-line p-4 flex items-center gap-3"><CheckCircle2 className="size-5 text-success" /><div><div className="text-xs text-ink-2">{t('import.result.imported')}</div><div className="text-xl font-semibold">{done.inserted}</div></div></div>
            <div className="rounded-lg border border-line p-4 flex items-center gap-3"><AlertTriangle className="size-5 text-warning" /><div><div className="text-xs text-ink-2">{t('import.result.skipped')}</div><div className="text-xl font-semibold">{done.skipped}</div></div></div>
            <div className="rounded-lg border border-line p-4 flex items-center gap-3"><XCircle className="size-5 text-danger" /><div><div className="text-xs text-ink-2">{t('import.result.failed')}</div><div className="text-xl font-semibold">{done.failed}</div></div></div>
          </div>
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
              <Button variant="ghost" onClick={() => { setFile(null); setBody([]); }}>{t('common.cancel')}</Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block">
                <span className="label">{t('perfImport.platform')} <span className="text-danger">*</span></span>
                <select className="input" value={effectivePlatform} onChange={(e) => void changePlatform(e.target.value)}>
                  {platforms.data?.map((p) => <option key={p.id} value={p.id}>{localized(p, i18n.language)}</option>)}
                </select>
              </label>
              {PERF_FIELDS.map((f) => (
                <label key={f.key} className="block">
                  <span className="label">{t(`perfImport.fields.${f.key}`)}{f.required && <span className="text-danger"> *</span>}</span>
                  <select className={clsx('input', f.required && mapping[f.key] === undefined && 'border-danger')} value={mapping[f.key] ?? ''}
                    onChange={(e) => setMapping((m) => ({ ...m, [f.key as PerfField]: e.target.value === '' ? undefined : Number(e.target.value) }))}>
                    <option value="">{t('import.notInFile')}</option>
                    {headers.map((h, i) => <option key={i} value={i}>{h || `#${i + 1}`}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-5 mb-6">
            {[
              { k: 'import.summary.total', v: sum.total, c: 'text-ink' },
              { k: 'import.summary.ready', v: sum.ready, c: 'text-success' },
              { k: 'import.summary.errorsCount', v: sum.errors, c: 'text-danger' },
              { k: 'perfImport.totalOrders', v: totals.orders.toLocaleString('en'), c: 'text-ink' },
              { k: 'perfImport.totalHours', v: totals.hours.toLocaleString('en', { maximumFractionDigits: 1 }), c: 'text-ink' },
            ].map((c) => <div key={c.k} className="card p-4"><div className="text-sm text-ink-2">{t(c.k)}</div><div className={clsx('text-2xl font-semibold tabular-nums', c.c)}>{c.v}</div></div>)}
          </div>

          <div className="card mb-6">
            <div className="flex flex-wrap gap-2 p-4 border-b border-line">
              {(['all', 'warnings', 'errors'] as const).map((f) => <Button key={f} size="sm" variant={filter === f ? 'primary' : 'secondary'} onClick={() => setFilter(f)}>{t(`import.filter.${f}`)}</Button>)}
            </div>
            <div className="overflow-x-auto max-h-[420px]">
              <table className="w-full">
                <thead className="sticky top-0"><tr>
                  <th className="th">#</th>{PERF_FIELDS.map((f) => <th key={f.key} className="th">{t(`perfImport.fields.${f.key}`)}</th>)}<th className="th">{t('common.status')}</th>
                </tr></thead>
                <tbody>
                  {visible.slice(0, 500).map((r) => (
                    <tr key={r.line} className={clsx(r.errors.length ? 'bg-danger-soft/40' : r.warnings.length ? 'bg-warning-soft/40' : '')}>
                      <td className="td text-xs text-ink-3">{r.line}</td>
                      <td className="td tabular-nums" dir="ltr">{r.work_date ?? '—'}</td>
                      <td className="td tabular-nums" dir="ltr">{r.rider_code || '—'}</td>
                      <td className="td tabular-nums">{r.orders_completed}</td>
                      <td className="td tabular-nums">{r.orders_cancelled}</td>
                      <td className="td tabular-nums">{r.working_hours ?? '—'}</td>
                      <td className="td tabular-nums">{r.actual_hours ?? '—'}</td>
                      <td className="td"><div className="flex flex-wrap gap-1">
                        {!r.errors.length && !r.warnings.length && <Badge tone="success">{t('import.ok')}</Badge>}
                        {r.errors.map((c) => <Badge key={c} tone="danger">{t(`perfImport.issues.${c}`)}</Badge>)}
                        {r.warnings.map((c) => <Badge key={c} tone="warning">{t(`perfImport.issues.${c}`)}</Badge>)}
                      </div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {visible.length > 500 && <p className="p-3 text-xs text-ink-3">{t('perfImport.showingFirst', { count: visible.length })}</p>}
            </div>
          </div>

          <div className="card p-5 flex flex-wrap items-center justify-between gap-4 mb-6">
            <div>
              <p className="text-sm text-ink-2 max-w-xl">{t('perfImport.confirmHint', { count: sum.ready })}</p>
              {missingRequired.length > 0 && <p className="text-xs text-danger mt-1">{t('import.mapRequired')}</p>}
            </div>
            <Button loading={busy} disabled={!canRun || missingRequired.length > 0 || !sum.ready || !effectivePlatform} onClick={() => void runImport()}>
              {t('perfImport.confirm', { count: sum.ready })}
            </Button>
          </div>
        </>
      )}
    </>
  );
}
