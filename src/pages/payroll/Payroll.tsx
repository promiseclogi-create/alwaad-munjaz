import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { PageHeader } from '../../components/ui';
import PayrollMonths from './PayrollMonths';
import SalarySystems from './SalarySystems';

export default function Payroll() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'months' | 'systems'>('months');
  return (
    <>
      <PageHeader title={t('nav.payroll')} subtitle={t('payroll.subtitle')} />
      <div className="inline-flex rounded-lg border border-line bg-surface-card p-1 mb-6">
        {(['months', 'systems'] as const).map((k) => (
          <button key={k} onClick={() => setTab(k)}
            className={clsx('px-4 h-9 rounded-md text-sm font-medium', tab === k ? 'bg-brand-600 text-white' : 'text-ink-2 hover:text-ink')}>
            {t(`payroll.tabs.${k}`)}
          </button>
        ))}
      </div>
      {tab === 'months' ? <PayrollMonths /> : <SalarySystems />}
    </>
  );
}
