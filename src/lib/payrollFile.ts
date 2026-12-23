// Monthly payroll file: Rider ID, orders, bonus and deduction columns.
import { cellToString, type CellValue } from './riderImport';

export type ColRole = 'ignore' | 'rider' | 'orders' | 'bonus' | 'deduction';
export interface ColPlan { index: number; header: string; role: ColRole; category: string }

const has = (h: string, words: string[]) => words.some((w) => h.includes(w));
export function canonicalCategory(header: string): string {
  const h = header.toLowerCase();
  if (has(h, ['car', 'rent', 'vehicle', 'سيارة', 'ايجار', 'إيجار', 'مركبة'])) return 'car_rent';
  if (has(h, ['fuel', 'petrol', 'gas', 'بنزين', 'وقود'])) return 'fuel';
  return header.trim();
}

/** Guess each column's role from its header and values. */
export function planColumns(headers: string[], body: CellValue[][]): ColPlan[] {
  let riderSeen = false; let ordersSeen = false;
  return headers.map((header, index) => {
    const h = header.toLowerCase().trim();
    const numeric = body.slice(0, 50).filter((r) => cellToString(r[index]) !== null).every((r) => Number.isFinite(Number(String(r[index]).replace(',', ''))));
    let role: ColRole = 'ignore';
    if (!riderSeen && has(h, ['rider', 'courier', 'driver', 'رقم المندوب', 'المندوب'])) { role = 'rider'; riderSeen = true; }
    else if (!ordersSeen && has(h, ['order', 'deliver', 'طلب', 'توصيل'])) { role = 'orders'; ordersSeen = true; }
    else if (has(h, ['name', 'اسم', 'iqama', 'إقامة', 'اقامة', 'iban', 'bank', 'بنك', 'city', 'مدينة', 'date', 'تاريخ', 'phone', 'جوال', 'distance', 'مسافة', 'km', 'salary', 'راتب', 'total', 'net', 'إجمالي', 'صافي'])) role = 'ignore';
    else if (has(h, ['bonus', 'incentive', 'reward', 'مكافأة', 'مكافاة', 'حافز', 'بونص'])) role = 'bonus';
    else if (numeric && h) role = 'deduction';
    return { index, header, role, category: role === 'bonus' ? 'bonus' : canonicalCategory(header) };
  });
}

export interface PayrollFileRow { line: number; rider_code: string; orders: number | null; adjustments: { kind: 'bonus' | 'deduction'; category: string; label: string; amount: number }[]; errors: string[] }

export function readPayrollFile(body: CellValue[][], plan: ColPlan[], known: Set<string>): PayrollFileRow[] {
  const riderCol = plan.find((p) => p.role === 'rider');
  const ordersCol = plan.find((p) => p.role === 'orders');
  const seen = new Set<string>();
  return body.map((r, i) => ({ r, line: i + 2 })).filter(({ r }) => r.some((c) => cellToString(c) !== null)).map(({ r, line }) => {
    const errors: string[] = [];
    const rider_code = riderCol ? cellToString(r[riderCol.index]) ?? '' : '';
    if (!rider_code) errors.push('missing_rider_id');
    else if (!known.has(rider_code)) errors.push('unknown_rider');
    else if (seen.has(rider_code)) errors.push('duplicate_rider');
    seen.add(rider_code);
    let orders: number | null = null;
    if (ordersCol) {
      const v = cellToString(r[ordersCol.index]);
      if (v !== null) { const n = Number(v.replace(',', '')); if (Number.isInteger(n) && n >= 0) orders = n; else errors.push('invalid_orders'); }
    }
    const adjustments: PayrollFileRow['adjustments'] = [];
    for (const p of plan) {
      if (p.role !== 'bonus' && p.role !== 'deduction') continue;
      const v = cellToString(r[p.index]); if (v === null) continue;
      const n = Number(v.replace(',', ''));
      if (!Number.isFinite(n)) { errors.push('invalid_amount'); continue; }
      if (n === 0) continue;
      adjustments.push({ kind: p.role, category: p.role === 'bonus' ? 'bonus' : p.category, label: p.header, amount: Math.round(Math.abs(n) * 100) / 100 });
    }
    return { line, rider_code, orders, adjustments, errors };
  });
}
