import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { BadgeCheck, CheckCircle2, Clock, Download, PenLine, Printer } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { Alert, Badge, Button, Logo, Spinner } from '../../components/ui';
import SignaturePad from '../../components/SignaturePad';
import { money, monthLabel } from './types';

export interface StatementData {
  line_id: string; month: string; period_status: string; rider_code: string; rider_name: string;
  system_ar: string | null; system_en: string | null; uses_distance: boolean | null; orders: number; avg_distance_km: number | null;
  band_ar: string | null; band_en: string | null; base_amount: number | null; additions: number; deductions: number; net_amount: number;
  released_at: string | null; transfer_status: 'transferred' | 'not_transferred'; transferred_at: string | null; transfer_note: string | null;
  adjustments: { kind: 'bonus' | 'deduction'; category: string; label: string | null; amount: number; waived: boolean }[];
  signatures: Partial<Record<'rider' | 'admin', { image: string; name: string; signed_at: string }>>;
}

const statementKey = (lineId: string) => ['payroll-statement', lineId];

function useStatement(lineId: string) {
  return useQuery({ queryKey: statementKey(lineId), queryFn: async () => {
    const { data, error } = await supabase.rpc('payroll_statement', { p_line: lineId });
    if (error) throw error;
    return data as StatementData;
  } });
}

function Row({ label, sub, value, text, sign, muted }: { label: string; sub?: string | null; value?: number | null; text?: string; sign?: '+' | '−'; muted?: boolean }) {
  return (
    <div className={clsx('flex items-center justify-between gap-4 py-3', muted && 'text-ink-3')}>
      <div><div className={clsx('font-medium', muted && 'line-through')}>{label}</div>{sub && <div className="text-xs text-ink-3">{sub}</div>}</div>
      <div className={clsx('tabular-nums font-semibold text-lg', !muted && sign === '+' && 'text-success', !muted && sign === '−' && 'text-danger', muted && 'line-through')} dir="ltr">
        {text ?? <>{sign && value ? sign : ''}{money(value ?? null)}</>}
      </div>
    </div>
  );
}

const dateTime = (s: string, lang: string) => new Date(s).toLocaleString(lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });

/** The salary statement as the rider sees it. `signAs` decides which signature box offers a Sign button. */
export default function Statement({ lineId, signAs, onSigned }: { lineId: string; signAs: 'rider' | 'admin' | null; onSigned?: () => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const st = useStatement(lineId);
  const [signing, setSigning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  if (st.isLoading) return <div className="p-10 flex justify-center"><Spinner /></div>;
  if (st.error || !st.data) return <Alert>{(st.error as Error)?.message ?? t('common.error')}</Alert>;
  const d = st.data;
  const sys = lang === 'ar' ? d.system_ar : d.system_en;
  const band = lang === 'ar' ? d.band_ar : d.band_en;
  const catName = (c: string, label: string | null) => (c === 'car_rent' || c === 'fuel' || c === 'bonus' ? t(`payroll.cat.${c}`) : label || c);
  const KNOWN = ['car_rent', 'fuel', 'bonus'];
  // a description is shown only when it adds something to the line name
  const extra = (a: StatementData['adjustments'][number]) => (a.label && a.label !== a.category && !KNOWN.includes(a.category) ? a.label : null);
  const bonuses = d.adjustments.filter((a) => a.kind === 'bonus');
  const deductions = d.adjustments.filter((a) => a.kind === 'deduction');

  // the statement card as an A4 PDF (rendered as an image, so Arabic text keeps its shape)
  const downloadPdf = async () => {
    if (!cardRef.current) return;
    setPdfBusy(true); setError(null);
    try {
      const [{ toCanvas }, { jsPDF }] = await Promise.all([import('html-to-image'), import('jspdf')]);
      const node = cardRef.current;
      // always lay the statement out at desktop width, whatever the screen size
      const W = 720;
      const clone = node.cloneNode(true) as HTMLDivElement;
      clone.style.width = `${W}px`; clone.style.position = 'fixed'; clone.style.left = '-10000px'; clone.style.top = '0';
      document.body.appendChild(clone);
      let canvas: HTMLCanvasElement;
      try {
        canvas = await toCanvas(clone, { pixelRatio: 2, backgroundColor: '#ffffff', width: W, height: clone.offsetHeight,
          style: { left: '0', position: 'static' }, filter: (n) => !(n instanceof HTMLElement && n.classList.contains('no-print')) });
      } finally { clone.remove(); }
      const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
      const pageW = 210; const pageH = 297; const margin = 10;
      const w = pageW - margin * 2; const h = (canvas.height / canvas.width) * w;
      const scale = Math.min(1, (pageH - margin * 2) / h);
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', margin + (w - w * scale) / 2, margin, w * scale, h * scale);
      pdf.save(`salary-statement-${d.rider_code}-${d.month.slice(0, 7)}.pdf`);
      if (signAs === 'admin') void supabase.rpc('log_export', { p_module: 'payroll', p_details: { statement: d.line_id, format: 'pdf' } });
    } catch (e) { setError((e as Error).message); } finally { setPdfBusy(false); }
  };

  const save = async (png: string) => {
    setSaving(true); setError(null);
    const { error: e } = await supabase.rpc('sign_payroll_statement', { p_line: lineId, p_role: signAs, p_image: png });
    setSaving(false);
    if (e) return setError(e.message);
    setSigning(false);
    await qc.invalidateQueries({ queryKey: statementKey(lineId) });
    onSigned?.();
  };

  const sigBox = (role: 'rider' | 'admin') => {
    const s = d.signatures[role];
    return (
      <div key={role} className="rounded-xl border border-line p-4 flex flex-col">
        <div className="text-sm font-semibold mb-2">{t(`statement.sig.${role}`)}</div>
        {s ? (
          <>
            <img src={s.image} alt={t(`statement.sig.${role}`)} className="h-24 object-contain bg-white rounded" />
            <div className="text-xs text-ink-2 mt-2 flex items-center gap-1"><CheckCircle2 className="size-3.5 text-success" />{s.name || '—'} · <span dir="ltr">{dateTime(s.signed_at, lang)}</span></div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-start justify-center gap-2 min-h-24">
            <span className="text-sm text-ink-3 flex items-center gap-1"><Clock className="size-4" />{t('statement.notSigned')}</span>
            {signAs === role && !signing && <Button className="no-print" icon={<PenLine className="size-4" />} onClick={() => setSigning(true)}>{t(`statement.signAs.${role}`)}</Button>}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="print-area max-w-2xl mx-auto">
      <div ref={cardRef} className="card overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-5 py-4 bg-sidebar text-sidebar-text">
          <div className="flex items-center gap-3"><Logo onDark className="h-10" /><div className="leading-tight"><div className="font-semibold">{t('app.name')}</div><div className="text-xs text-sidebar-muted">{t('statement.title')}</div></div></div>
          <div className="text-end"><div className="text-xs text-sidebar-muted">{t('statement.month')}</div><div className="font-semibold">{monthLabel(d.month, lang)}</div></div>
        </div>

        <div className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><div className="text-xs text-ink-2">{t('statement.rider')}</div><div className="text-lg font-semibold" dir="auto">{d.rider_name}</div><div className="text-sm text-ink-2 tabular-nums" dir="ltr">{t('dash.table.riderId')}: {d.rider_code}</div></div>
            <div className="flex flex-wrap gap-2">
              <Badge tone={d.transfer_status === 'transferred' ? 'success' : 'warning'}>{t(`statement.transfer.${d.transfer_status}`)}</Badge>
              {d.signatures.admin && <Badge tone="brand"><span className="inline-flex items-center gap-1"><BadgeCheck className="size-3.5" />{t('statement.verified')}</span></Badge>}
            </div>
          </div>

          <div className="mt-5 rounded-2xl bg-brand-50 border border-brand-100 p-5 text-center">
            <div className="text-sm text-ink-2">{t('statement.net')}</div>
            <div className="text-4xl font-bold text-brand-700 tabular-nums mt-1" dir="ltr">{money(d.net_amount)} <span className="text-lg font-semibold">{t('statement.sar')}</span></div>
            {d.transfer_status === 'transferred' && d.transferred_at && <div className="text-xs text-ink-2 mt-2">{t('statement.transferredOn')} <span dir="ltr">{dateTime(d.transferred_at, lang)}</span>{d.transfer_note && <> · {d.transfer_note}</>}</div>}
          </div>

          <div className="mt-5 space-y-3">
            <div className="rounded-xl bg-surface-muted px-4 py-3 flex items-center justify-between gap-4">
              <span className="font-medium">{t('statement.orders')}</span>
              <span className="text-xl font-bold tabular-nums" dir="ltr">{d.orders.toLocaleString('en')}</span>
            </div>

            <div className="rounded-xl bg-sky-50 border border-sky-200 px-4 py-4 flex items-center justify-between gap-4">
              <div>
                <div className="text-lg font-bold">{t('statement.base')}</div>
                <div className="text-xs text-ink-2">{[sys, d.uses_distance && band ? `${band}${d.avg_distance_km != null ? ` (${d.avg_distance_km} ${t('statement.km')})` : ''}` : null].filter(Boolean).join(' · ')}</div>
              </div>
              <div className="text-2xl font-bold tabular-nums text-sky-900" dir="ltr">{money(d.base_amount)}</div>
            </div>

            {bonuses.length > 0 && (
              <div className="rounded-xl bg-success-soft border border-success/30 px-4 py-2">
                <div className="text-sm font-bold text-success pt-1">{t('statement.additionsTitle')}</div>
                <div className="divide-y divide-success/20">
                  {bonuses.map((a, i) => <Row key={`b${i}`} label={catName(a.category, a.label)} sub={extra(a)} value={Number(a.amount)} sign="+" />)}
                </div>
              </div>
            )}

            {deductions.length > 0 && (
              <div className="rounded-xl bg-danger-soft border border-danger/30 px-4 py-2">
                <div className="text-sm font-bold text-danger pt-1">{t('statement.deductionsTitle')}</div>
                <div className="divide-y divide-danger/20">
                  {deductions.map((a, i) => <Row key={`d${i}`} label={catName(a.category, a.label)} sub={a.waived ? t('statement.companyPays') : extra(a)} value={Number(a.amount)} sign="−" muted={a.waived} />)}
                </div>
                <div className="flex items-center justify-between gap-4 py-2 border-t-2 border-danger/40 font-bold text-danger">
                  <span>{t('statement.totalDeductions')}</span><span className="tabular-nums text-lg" dir="ltr">−{money(d.deductions)}</span>
                </div>
              </div>
            )}

            <div className="rounded-xl bg-brand-600 text-white px-4 py-4 flex items-center justify-between gap-4">
              <span className="text-lg font-bold">{t('statement.net')}</span>
              <span className="text-3xl font-bold tabular-nums" dir="ltr">{money(d.net_amount)} <span className="text-base font-semibold">{t('statement.sar')}</span></span>
            </div>
          </div>

          <div className="grid gap-3 grid-cols-2 mt-5">
            {sigBox('rider')}
            {sigBox('admin')}
          </div>
          {signing && signAs && <div className="mt-4 no-print"><SignaturePad saving={saving} onSave={(p) => void save(p)} onCancel={() => setSigning(false)} /></div>}
          {error && <div className="mt-3"><Alert>{error}</Alert></div>}
        </div>
      </div>
      <div className="flex flex-wrap justify-center gap-2 mt-4 no-print">
        <Button loading={pdfBusy} icon={<Download className="size-4" />} onClick={() => void downloadPdf()}>{t('statement.downloadPdf')}</Button>
        <Button variant="secondary" icon={<Printer className="size-4" />} onClick={() => window.print()}>{t('statement.printOnly')}</Button>
      </div>
    </div>
  );
}
