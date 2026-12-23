import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowRight, BadgeCheck, ChevronLeft, PenLine, Wallet } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { Alert, Badge, Button, EmptyState, PageHeader, Spinner } from '../components/ui';
import Statement from './payroll/Statement';
import { money, monthLabel } from './payroll/types';

interface MyStatement { line_id: string; month: string; net_amount: number; transfer_status: 'transferred' | 'not_transferred'; rider_signed: boolean; admin_signed: boolean }

/** The signed-in rider's salary statements: only months the admin has finalized for him. */
export default function MySalary() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['my-statements'], queryFn: async () => {
    const { data, error } = await supabase.rpc('my_payroll_statements'); if (error) throw error;
    return data as MyStatement[];
  } });

  if (open) return (
    <>
      <Button variant="ghost" className="mb-4 no-print" icon={<ArrowRight className="size-4 ltr:rotate-180" />} onClick={() => setOpen(null)}>{t('statement.back')}</Button>
      <Statement lineId={open} signAs="rider" onSigned={() => void qc.invalidateQueries({ queryKey: ['my-statements'] })} />
    </>
  );

  return (
    <>
      <PageHeader title={t('statement.myTitle')} subtitle={t('statement.mySubtitle')} />
      {list.isLoading ? <div className="p-10 flex justify-center"><Spinner /></div> : list.error ? <Alert>{(list.error as Error).message}</Alert> : !list.data?.length ? (
        <div className="card"><EmptyState icon={<Wallet className="size-10" />} title={t('statement.none')} body={t('statement.noneBody')} /></div>
      ) : (
        <div className="grid gap-3 max-w-2xl">
          {list.data.map((s) => (
            <button key={s.line_id} type="button" onClick={() => setOpen(s.line_id)}
              className="card p-4 flex items-center gap-4 text-start hover:border-brand-300 transition-colors">
              <div className="size-11 rounded-xl bg-brand-50 text-brand-700 flex items-center justify-center shrink-0"><Wallet className="size-5" /></div>
              <div className="flex-1 min-w-0">
                <div className="font-semibold">{monthLabel(s.month, i18n.language)}</div>
                <div className="flex flex-wrap gap-1.5 mt-1">
                  <Badge tone={s.transfer_status === 'transferred' ? 'success' : 'warning'}>{t(`statement.transfer.${s.transfer_status}`)}</Badge>
                  {!s.rider_signed && <Badge tone="brand"><span className="inline-flex items-center gap-1"><PenLine className="size-3" />{t('statement.pleaseSign')}</span></Badge>}
                  {s.admin_signed && <Badge tone="neutral"><span className="inline-flex items-center gap-1"><BadgeCheck className="size-3" />{t('statement.verified')}</span></Badge>}
                </div>
              </div>
              <div className="text-end">
                <div className="text-xs text-ink-2">{t('statement.net')}</div>
                <div className={clsx('text-lg font-bold tabular-nums', s.net_amount < 0 ? 'text-danger' : 'text-success')} dir="ltr">{money(s.net_amount)}</div>
              </div>
              <ChevronLeft className="size-5 text-ink-3 ltr:rotate-180" />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
