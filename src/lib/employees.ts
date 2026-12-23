// Pure helpers for the Employees module.

export type DocState = 'expired' | 'soon' | 'ok' | 'missing';

/** Document expiry state relative to today; "soon" = within `days` days. */
export function docState(expiry: string | null | undefined, today: string, days = 60): DocState {
  if (!expiry) return 'missing';
  if (expiry < today) return 'expired';
  const limit = new Date(today + 'T00:00:00Z'); limit.setUTCDate(limit.getUTCDate() + days);
  return expiry <= limit.toISOString().slice(0, 10) ? 'soon' : 'ok';
}

/** Next code in the same style as the highest existing one (EMP-007 -> EMP-008). Defaults to EMP-001. */
export function nextEmployeeCode(codes: string[]): string {
  let best: { prefix: string; num: number; width: number } | null = null;
  for (const c of codes) {
    const m = c.trim().match(/^(.*?)(\d+)$/);
    if (!m) continue;
    const num = Number(m[2]);
    if (!best || num > best.num) best = { prefix: m[1], num, width: m[2].length };
  }
  if (!best) return 'EMP-001';
  return best.prefix + String(best.num + 1).padStart(best.width, '0');
}

export const isValidSaudiId = (v: string) => /^[12]\d{9}$/.test(v);
