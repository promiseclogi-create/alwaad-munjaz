import type { ReactNode } from 'react';

export function Kpi({ icon, label, value, sub }: { icon: ReactNode; label: string; value: string; sub?: string }) {
  return (
    <div className="card p-4 flex items-start gap-3">
      <div className="size-10 rounded-lg bg-brand-50 text-brand-600 flex items-center justify-center shrink-0">{icon}</div>
      <div className="min-w-0">
        <div className="text-xs text-ink-2">{label}</div>
        <div className="text-2xl font-semibold tabular-nums leading-tight"><bdi dir="ltr">{value}</bdi></div>
        {sub && <div className="text-xs text-ink-3 mt-0.5">{sub}</div>}
      </div>
    </div>
  );
}

export function ChartCard({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <div className="card p-5">
      <h3 className="font-semibold text-sm">{title}</h3>
      {subtitle && <p className="text-xs text-ink-2 mt-0.5">{subtitle}</p>}
      <div className="h-64 mt-3" dir="ltr">{children}</div>
    </div>
  );
}
