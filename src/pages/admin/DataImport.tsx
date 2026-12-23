import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import DeleteImportButton from '../../components/DeleteImportButton';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { downloadText, parseFile } from '../../lib/files';
import PerformanceImport from './PerformanceImport';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Upload, XCircle } from 'lucide-react';
import clsx from 'clsx';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import {
  RIDER_FIELDS, autoDetect, buildRows, summarise, toCsv,
  type CellValue, type Mapping, type RiderField, type ValidatedRow,
} from '../../lib/riderImport';
import { Alert, Badge, Button, EmptyState, PageHeader, Spinner } from '../../components/ui';

type Step = 'upload' | 'review' | 'done';
type ImportResult = { rider_code: string; status: 'imported' | 'skipped' | 'failed'; username?: string; temp_password?: string; reason?: string };

function RiderImport() {
  const { t } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>('upload');
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [body, setBody] = useState<CellValue[][]>([]);
  const [mapping, setMapping] = useState<Mapping>({});
  const [existing, setExisting] = useState<Set<string>>(new Set());
  const [activate, setActivate] = useState(true);
  const [pwMode, setPwMode] = useState<'shared' | 'random'>('shared');
  const [sharedPw, setSharedPw] = useState('');
  const [filter, setFilter] = useState<'all' | 'errors' | 'warnings'>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<ImportResult[] | null>(null);
  const [downloaded, setDownloaded] = useState(false);

  const canRun = can('data_import', 'approve') && can('users', 'create');

  const rows: ValidatedRow[] = useMemo(() => buildRows(headers, body, mapping, existing), [headers, body, mapping, existing]);
  const sum = summarise(rows);
  const missingRequired = RIDER_FIELDS.filter((f) => f.required && mapping[f.key] === undefined);
  const visible = rows.filter((r) => filter === 'all' || (filter === 'errors' ? r.errors.length : r.warnings.length && !r.errors.length));

  const onFile = async (f: File) => {
    setError(null); setBusy(true);
    try {
      const parsed = await parseFile(f);
      if (!parsed.headers.length || !parsed.body.length) throw new Error(t('import.emptyFile'));
      const m = autoDetect(parsed.headers);
      // check which rider IDs already exist (never overwrite)
      const codeCol = m.rider_code;
      const codes = codeCol === undefined ? [] : parsed.body.map((r) => r[codeCol]).filter((v) => v !== null && v !== undefined && v !== '').map((v) => (typeof v === 'number' ? v.toFixed(0) : String(v).trim()));
      const found = new Set<string>();
      for (let i = 0; i < codes.length; i += 200) {
        const { data, error: e } = await supabase.from('riders').select('rider_code').in('rider_code', codes.slice(i, i + 200));
        if (e) throw e;
        data?.forEach((d) => found.add(d.rider_code));
      }
      setFile(f); setHeaders(parsed.headers); setBody(parsed.body); setMapping(m); setExisting(found);
      setStep('review');
    } catch (e) {
      setError((e as Error).message || t('import.parseError'));
    } finally { setBusy(false); }
  };

  const runImport = async () => {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const { data: imp, error: e1 } = await supabase.from('import_history')
        .insert({ kind: 'riders', file_name: file.name, status: 'validated', column_mapping: mapping, total_rows: rows.length })
        .select('id').single();
      if (e1) throw e1;
      const path = `${imp.id}/${file.name.replace(/[^\w.-]+/g, '_')}`;
      const { error: upErr } = await supabase.storage.from('imports').upload(path, file);
      if (!upErr) await supabase.from('import_history').update({ storage_path: path }).eq('id', imp.id);

      const payload = rows.filter((r) => !r.errors.length).map((r) => r.row);
      const { data, error: fnErr } = await supabase.functions.invoke('import-riders', {
        body: { import_id: imp.id, activate, rows: payload, ...(pwMode === 'shared' ? { shared_password: sharedPw } : {}) },
      });
      if (fnErr) {
        let code = fnErr.message;
        try { const ctx = (fnErr as { context?: Response }).context; if (ctx) code = (await ctx.json()).error ?? code; } catch { /* ignore */ }
        throw new Error(code);
      }
      // rows the client already rejected are reported as failed too
      const clientFailed: ImportResult[] = rows.filter((r) => r.errors.length)
        .map((r) => ({ rider_code: r.row.rider_code, status: r.errors.includes('already_exists') || r.errors.includes('duplicate_in_file') ? 'skipped' : 'failed', reason: r.errors.join(', ') }));
      setResults([...(data.results as ImportResult[]), ...clientFailed]);
      setStep('done');
      await qc.invalidateQueries({ queryKey: ['import-history'] });
      await qc.invalidateQueries({ queryKey: ['profiles'] });
    } catch (e) {
      setError(t(`import.errors.${(e as Error).message}`, { defaultValue: (e as Error).message }));
    } finally { setBusy(false); }
  };

  const downloadCredentials = () => {
    if (!results) return;
    const nameOf = new Map(rows.map((r) => [r.row.rider_code, [r.row.full_name, r.row.full_name_ar]]));
    const withPw = results.some((r) => r.temp_password);
    const lines = results.filter((r) => r.status === 'imported').map((r) => [r.rider_code, nameOf.get(r.rider_code)?.[0] ?? '', nameOf.get(r.rider_code)?.[1] ?? '', r.username ?? '', ...(withPw ? [r.temp_password ?? ''] : [])]);
    downloadText(`rider-logins-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(['Rider ID', 'English Name', 'Arabic Name', 'Username', ...(withPw ? ['Temporary Password'] : [])], lines));
    setDownloaded(true);
  };

  const reset = () => { setStep('upload'); setFile(null); setHeaders([]); setBody([]); setResults(null); setDownloaded(false); setError(null); };

  return (
    <>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}

      {step === 'upload' && (
        <div className="card p-8 mb-6">
          <div className="flex flex-col items-center text-center gap-3">
            <div className="size-14 rounded-full bg-brand-50 text-brand-600 flex items-center justify-center"><FileSpreadsheet className="size-7" /></div>
            <h2 className="font-semibold">{t('import.ridersTitle')}</h2>
            <p className="text-sm text-ink-2 max-w-lg">{t('import.ridersHint')}</p>
            <input ref={fileInput} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ''; }} />
            <Button loading={busy} icon={<Upload className="size-4" />} onClick={() => fileInput.current?.click()} disabled={!can('data_import', 'create')}>{t('import.chooseFile')}</Button>
          </div>
        </div>
      )}

      {step === 'review' && (
        <>
          <div className="card p-5 mb-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <h2 className="font-semibold">{t('import.mapping')} <span className="text-ink-2 font-normal text-sm">· {file?.name}</span></h2>
              <Button variant="ghost" onClick={reset}>{t('common.cancel')}</Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {RIDER_FIELDS.map((f) => (
                <label key={f.key} className="block">
                  <span className="label">{t(`import.fields.${f.key}`)}{f.required && <span className="text-danger"> *</span>}</span>
                  <select className={clsx('input', f.required && mapping[f.key] === undefined && 'border-danger')} value={mapping[f.key] ?? ''}
                    onChange={(e) => setMapping((m) => ({ ...m, [f.key as RiderField]: e.target.value === '' ? undefined : Number(e.target.value) }))}>
                    <option value="">{t('import.notInFile')}</option>
                    {headers.map((h, i) => <option key={i} value={i}>{h || `#${i + 1}`}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <p className="text-xs text-ink-3 mt-3">{t('import.extraHint')}</p>
          </div>

          <div className="grid gap-4 sm:grid-cols-4 mb-6">
            {[
              { k: 'total', v: sum.total, tone: 'text-ink' },
              { k: 'ready', v: sum.ready, tone: 'text-success' },
              { k: 'withWarnings', v: sum.withWarnings, tone: 'text-warning' },
              { k: 'errorsCount', v: sum.errors, tone: 'text-danger' },
            ].map((c) => (
              <div key={c.k} className="card p-4"><div className="text-sm text-ink-2">{t(`import.summary.${c.k}`)}</div><div className={clsx('text-2xl font-semibold tabular-nums', c.tone)}>{c.v}</div></div>
            ))}
          </div>

          <div className="card mb-6">
            <div className="flex flex-wrap gap-2 p-4 border-b border-line">
              {(['all', 'warnings', 'errors'] as const).map((f) => (
                <Button key={f} size="sm" variant={filter === f ? 'primary' : 'secondary'} onClick={() => setFilter(f)}>{t(`import.filter.${f}`)}</Button>
              ))}
            </div>
            <div className="overflow-x-auto max-h-[480px]">
              <table className="w-full">
                <thead className="sticky top-0"><tr>
                  <th className="th">#</th><th className="th">{t('import.fields.rider_code')}</th><th className="th">{t('import.fields.full_name')}</th>
                  <th className="th">{t('import.fields.full_name_ar')}</th><th className="th">{t('import.fields.national_id')}</th>
                  <th className="th">{t('import.fields.bank_name')}</th><th className="th">IBAN</th><th className="th">{t('common.status')}</th>
                </tr></thead>
                <tbody>
                  {visible.map((r) => (
                    <tr key={r.line} className={clsx(r.errors.length ? 'bg-danger-soft/40' : r.warnings.length ? 'bg-warning-soft/40' : '')}>
                      <td className="td text-ink-3 text-xs">{r.line}</td>
                      <td className="td tabular-nums" dir="ltr">{r.row.rider_code || '—'}</td>
                      <td className="td" dir="ltr">{r.row.full_name || '—'}</td>
                      <td className="td" dir="rtl">{r.row.full_name_ar || '—'}</td>
                      <td className="td tabular-nums" dir="ltr">{r.row.national_id || '—'}</td>
                      <td className="td">{r.row.bank_name || '—'}</td>
                      <td className="td font-mono text-xs" dir="ltr">{r.row.iban ? `${r.row.iban.slice(0, 4)}…${r.row.iban.slice(-4)}` : '—'}</td>
                      <td className="td">
                        <div className="flex flex-wrap gap-1">
                          {!r.errors.length && !r.warnings.length && <Badge tone="success">{t('import.ok')}</Badge>}
                          {r.errors.map((c) => <Badge key={c} tone="danger">{t(`import.issues.${c}`)}</Badge>)}
                          {r.warnings.map((c) => <Badge key={c} tone="warning">{t(`import.issues.${c}`)}</Badge>)}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-brand-600" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
                {t('import.activateNow')}
              </label>
              <fieldset className="space-y-2 pt-1">
                <legend className="text-sm font-medium mb-1">{t('import.pwMode')}</legend>
                <label className="flex items-center gap-2 text-sm">
                  <input type="radio" name="pwmode" className="accent-brand-600" checked={pwMode === 'shared'} onChange={() => setPwMode('shared')} />
                  {t('import.pwShared')}
                </label>
                {pwMode === 'shared' && (
                  <input className="input max-w-xs" dir="ltr" type="password" autoComplete="new-password" minLength={8}
                    placeholder={t('import.pwSharedPlaceholder')} value={sharedPw} onChange={(e) => setSharedPw(e.target.value)} />
                )}
                <label className="flex items-center gap-2 text-sm">
                  <input type="radio" name="pwmode" className="accent-brand-600" checked={pwMode === 'random'} onChange={() => setPwMode('random')} />
                  {t('import.pwRandom')}
                </label>
                <p className="text-xs text-ink-3">{t('import.pwHint')}</p>
              </fieldset>
              <p className="text-xs text-ink-2 max-w-xl">{t('import.confirmHint', { count: sum.ready })}</p>
              {missingRequired.length > 0 && <p className="text-xs text-danger">{t('import.mapRequired')}</p>}
              {!canRun && <p className="text-xs text-danger">{t('import.noPermission')}</p>}
            </div>
            <Button loading={busy} disabled={!canRun || missingRequired.length > 0 || sum.ready === 0 || (pwMode === 'shared' && sharedPw.length < 8)} onClick={() => void runImport()}>
              {t('import.confirm', { count: sum.ready })}
            </Button>
          </div>
        </>
      )}

      {step === 'done' && results && (
        <div className="card p-6 mb-6">
          <h2 className="font-semibold mb-4">{t('import.resultTitle')}</h2>
          <div className="grid gap-4 sm:grid-cols-4 mb-5">
            {(['imported', 'skipped', 'failed'] as const).map((s) => (
              <div key={s} className="rounded-lg border border-line p-4 flex items-center gap-3">
                {s === 'imported' ? <CheckCircle2 className="size-5 text-success" /> : s === 'skipped' ? <AlertTriangle className="size-5 text-warning" /> : <XCircle className="size-5 text-danger" />}
                <div><div className="text-xs text-ink-2">{t(`import.result.${s}`)}</div><div className="text-xl font-semibold">{results.filter((r) => r.status === s).length}</div></div>
              </div>
            ))}
            <div className="rounded-lg border border-line p-4"><div className="text-xs text-ink-2">{t('import.summary.total')}</div><div className="text-xl font-semibold">{results.length}</div></div>
          </div>
          {results.some((r) => r.status === 'imported') && (
            <div className="mb-5">
              <Alert tone="warning">{results.some((r) => r.temp_password) ? t('import.credentialsWarning') : t('import.sharedDone')}</Alert>
              <div className="mt-3 flex gap-2">
                <Button icon={<Download className="size-4" />} onClick={downloadCredentials}>{t('import.downloadCredentials')}</Button>
                {downloaded && <Badge tone="success">{t('common.saved')}</Badge>}
              </div>
            </div>
          )}
          {results.some((r) => r.status !== 'imported') && (
            <ul className="text-sm divide-y divide-line border border-line rounded-lg mb-5">
              {results.filter((r) => r.status !== 'imported').map((r, i) => (
                <li key={i} className="flex justify-between gap-3 px-3 py-2"><span dir="ltr">{r.rider_code || '—'}</span><span className="text-ink-2">{r.reason}</span></li>
              ))}
            </ul>
          )}
          <Button variant="secondary" onClick={() => { if (!downloaded && results.some((r) => r.temp_password) && !window.confirm(t('import.leaveWithoutDownload'))) return; reset(); }}>{t('import.newImport')}</Button>
        </div>
      )}

    </>
  );
}

function ImportHistory() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const history = useQuery({
    queryKey: ['import-history'],
    queryFn: async () => {
      const { data, error } = await supabase.from('import_history').select('*').order('created_at', { ascending: false }).limit(60);
      if (error) throw error;
      return data;
    },
  });
  const fmt = (s: string) => new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(s));
  return (
      <div className="card">
        <div className="p-4 border-b border-line font-semibold">{t('import.history')}</div>
        {msg && <div className="p-4 pb-0"><Alert tone="success">{msg}</Alert></div>}
        {history.isLoading ? <div className="p-6 flex justify-center"><Spinner /></div> : !history.data?.length ? <EmptyState title={t('common.noResults')} /> : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr>
                <th className="th">{t('audit.time')}</th><th className="th">{t('import.file')}</th><th className="th">{t('common.status')}</th>
                <th className="th">{t('import.summary.total')}</th><th className="th">{t('import.result.imported')}</th><th className="th">{t('import.result.skipped')}</th><th className="th">{t('import.result.failed')}</th><th className="th" />
              </tr></thead>
              <tbody>
                {history.data.map((h) => (
                  <tr key={h.id}>
                    <td className="td text-xs text-ink-2">{fmt(h.created_at)}</td>
                    <td className="td" dir="ltr">{h.file_name} <span className="text-ink-3 text-xs">· {t(`import.kinds.${h.kind}`, { defaultValue: h.kind })}</span>{h.column_mapping?.report_date && <span className="text-ink-3 text-xs"> · {h.column_mapping.report_date}</span>}{h.column_mapping?.payroll_month && <span className="text-ink-3 text-xs"> · {String(h.column_mapping.payroll_month).slice(0, 7)}</span>}</td>
                    <td className="td"><Badge tone={h.status === 'imported' ? 'success' : h.status === 'failed' ? 'danger' : 'neutral'}>{h.status === 'cancelled' ? t('delImport.deleted') : h.status}</Badge></td>
                    <td className="td tabular-nums">{h.total_rows}</td><td className="td tabular-nums">{h.imported_rows}</td>
                    <td className="td tabular-nums">{h.skipped_rows}</td><td className="td tabular-nums">{h.failed_rows}</td>
                    <td className="td">{h.status !== 'cancelled' && (h.kind === 'performance' || (h.kind === 'other' && h.column_mapping?.payroll_month)) && (
                      <DeleteImportButton id={h.id} fileName={h.file_name} kind={h.kind === 'performance' ? 'performance' : 'payroll'}
                        onDone={(m) => { setMsg(m); void qc.invalidateQueries({ queryKey: ['import-history'] }); void qc.invalidateQueries({ queryKey: ['perf'] }); void qc.invalidateQueries({ queryKey: ['payroll-lines'] }); }} />)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
  );
}

export default function DataImport() {
  const { t } = useTranslation();
  const [kind, setKind] = useState<'riders' | 'performance'>('performance');
  return (
    <>
      <PageHeader title={t('import.title')} subtitle={t('import.subtitle')} />
      <div className="inline-flex rounded-lg border border-line bg-surface-card p-1 mb-6">
        {(['performance', 'riders'] as const).map((k) => (
          <button key={k} onClick={() => setKind(k)}
            className={clsx('px-4 h-9 rounded-md text-sm font-medium', kind === k ? 'bg-brand-600 text-white' : 'text-ink-2 hover:text-ink')}>
            {t(`import.kinds.${k}`)}
          </button>
        ))}
      </div>
      {kind === 'riders' ? <RiderImport /> : <PerformanceImport />}
      <ImportHistory />
    </>
  );
}
