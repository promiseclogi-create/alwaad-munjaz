import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { BadgeCheck, CheckCircle2, Clock, PenLine, Printer } from 'lucide-react';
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
      <div className="card overflow-hidden">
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

          <div className="mt-5 divide-y divide-line">
            <Row label={t('statement.orders')} text={d.orders.toLocaleString('en')} />
            <Row label={t('statement.base')} sub={[sys, d.uses_distance && band ? `${band}${d.avg_distance_km != null ? ` (${d.avg_distance_km} ${t('statement.km')})` : ''}` : null].filter(Boolean).join(' · ')} value={d.base_amount} />
            {bonuses.map((a, i) => <Row key={`b${i}`} label={catName(a.category, a.label)} sub={extra(a)} value={Number(a.amount)} sign="+" />)}
            {deductions.map((a, i) => <Row key={`d${i}`} label={catName(a.category, a.label)} sub={a.waived ? t('statement.companyPays') : extra(a)} value={Number(a.amount)} sign="−" muted={a.waived} />)}
            <div className="flex items-center justify-between gap-4 py-3 font-bold text-lg">
              <span>{t('statement.net')}</span><span className="tabular-nums" dir="ltr">{money(d.net_amount)}</span>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 mt-5">
            {sigBox('rider')}
            {sigBox('admin')}
          </div>
          {signing && signAs && <div className="mt-4 no-print"><SignaturePad saving={saving} onSave={(p) => void save(p)} onCancel={() => setSigning(false)} /></div>}
          {error && <div className="mt-3"><Alert>{error}</Alert></div>}
        </div>
      </div>
      <div className="flex justify-center mt-4 no-print"><Button variant="secondary" icon={<Printer className="size-4" />} onClick={() => window.print()}>{t('statement.print')}</Button></div>
    </div>
  );
}
