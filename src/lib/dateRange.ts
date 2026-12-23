export type Preset = 'today' | 'yesterday' | 'last7' | 'this_week' | 'this_month' | 'last_month' | 'this_quarter' | 'this_year' | 'custom';
export const PRESETS: Preset[] = ['today', 'yesterday', 'last7', 'this_week', 'this_month', 'last_month', 'this_quarter', 'this_year', 'custom'];

/** Local-date ISO string (YYYY-MM-DD), not UTC, so "today" matches Saudi time. */
export function iso(d: Date): string {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Week starts on Sunday (Saudi working week). */
export function presetRange(p: Exclude<Preset, 'custom'>, now = new Date()): { from: string; to: string } {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const add = (x: Date, days: number) => new Date(x.getFullYear(), x.getMonth(), x.getDate() + days);
  switch (p) {
    case 'today': return { from: iso(d), to: iso(d) };
    case 'yesterday': { const y = add(d, -1); return { from: iso(y), to: iso(y) }; }
    case 'last7': return { from: iso(add(d, -6)), to: iso(d) };
    case 'this_week': return { from: iso(add(d, -d.getDay())), to: iso(d) };
    case 'this_month': return { from: iso(new Date(d.getFullYear(), d.getMonth(), 1)), to: iso(d) };
    case 'last_month': return { from: iso(new Date(d.getFullYear(), d.getMonth() - 1, 1)), to: iso(new Date(d.getFullYear(), d.getMonth(), 0)) };
    case 'this_quarter': return { from: iso(new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1)), to: iso(d) };
    case 'this_year': return { from: iso(new Date(d.getFullYear(), 0, 1)), to: iso(d) };
  }
}

/** Every date between from and to inclusive (for gap-free charts). */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  for (let d = new Date(fy, fm - 1, fd); d <= new Date(ty, tm - 1, td); d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) out.push(iso(d));
  return out;
}
