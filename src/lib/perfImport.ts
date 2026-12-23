// Pure helpers for importing daily rider performance (orders + hours).
import { iso } from './dateRange';
import { cellToString, type CellValue } from './riderImport';

export const PERF_FIELDS = [
  { key: 'work_date', required: true, synonyms: ['date', 'day', 'work date', 'order date', 'التاريخ', 'اليوم'] },
  { key: 'rider_code', required: true, synonyms: ['rider id', 'riderid', 'rider code', 'driver id', 'courier id', 'id', 'رقم المندوب', 'رقم السائق'] },
  { key: 'orders_completed', required: true, synonyms: ['orders', 'completed orders', 'delivered orders', 'delivered', 'total orders', 'الطلبات', 'الطلبات المكتملة', 'عدد الطلبات'] },
  { key: 'orders_cancelled', required: false, synonyms: ['cancelled', 'cancelled orders', 'canceled orders', 'الطلبات الملغاة', 'ملغي'] },
  { key: 'working_hours', required: false, synonyms: ['working hours', 'scheduled hours', 'shift hours', 'ساعات العمل', 'ساعات الدوام'] },
  { key: 'actual_hours', required: false, synonyms: ['actual hours', 'actual working hours', 'online hours', 'logged hours', 'الساعات الفعلية', 'ساعات العمل الفعلية'] },
] as const;
export type PerfField = (typeof PERF_FIELDS)[number]['key'];
export type PerfMapping = Partial<Record<PerfField, number>>;

const norm = (s: string) => s.toLowerCase().replace(/[\s_\-./]+/g, ' ').trim();
export function autoDetectPerf(headers: string[]): PerfMapping {
  const m: PerfMapping = {};
  const used = new Set<number>();
  for (const f of PERF_FIELDS) {
    const idx = headers.findIndex((h, i) => !used.has(i) && (f.synonyms as readonly string[]).includes(norm(h)));
    if (idx >= 0) { m[f.key] = idx; used.add(idx); }
  }
  return m;
}

/** Accepts Excel dates, Excel serial numbers, YYYY-MM-DD, DD/MM/YYYY and DD-MM-YYYY. */
export function parseDate(v: CellValue): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}`;
  if (typeof v === 'number') {
    if (v < 20000 || v > 80000) return null; // Excel serial range (1954..2119)
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) return valid(+m[3], +m[2], +m[1]);
  return null;
}
function valid(y: number, mo: number, d: number) {
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d ? iso(dt) : null;
}

/** Hours as decimal (7.5) or clock text (7:30 / 07:30:00). */
export function parseHours(v: CellValue): number | null | 'invalid' {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v >= 0 && v <= 24 ? Math.round(v * 100) / 100 : 'invalid';
  const s = String(v).trim();
  const clock = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (clock) {
    const h = +clock[1] + +clock[2] / 60 + (clock[3] ? +clock[3] / 3600 : 0);
    return h <= 24 ? Math.round(h * 100) / 100 : 'invalid';
  }
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= 24 ? Math.round(n * 100) / 100 : 'invalid';
}

function parseCount(v: CellValue): number | null | 'invalid' {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isInteger(n) && n >= 0 ? n : 'invalid';
}

export type PerfIssue = 'missing_date' | 'invalid_date' | 'future_date' | 'missing_rider_id' | 'unknown_rider' | 'invalid_orders'
  | 'invalid_cancelled' | 'invalid_hours' | 'duplicate_in_file' | 'already_exists' | 'no_hours';

export interface PerfRow { line: number; work_date: string | null; rider_code: string; orders_completed: number; orders_cancelled: number; working_hours: number | null; actual_hours: number | null; errors: PerfIssue[]; warnings: PerfIssue[] }

export function buildPerfRows(body: CellValue[][], m: PerfMapping, knownRiders: Set<string>, existingKeys: Set<string>, today = iso(new Date())): PerfRow[] {
  const get = (r: CellValue[], f: PerfField) => (m[f] === undefined ? null : r[m[f]!]);
  const seen = new Set<string>();
  return body
    .map((r, i) => ({ r, line: i + 2 }))
    .filter(({ r }) => r.some((c) => cellToString(c) !== null))
    .map(({ r, line }) => {
      const errors: PerfIssue[] = []; const warnings: PerfIssue[] = [];
      const rawDate = get(r, 'work_date');
      const work_date = parseDate(rawDate);
      if (cellToString(rawDate) === null) errors.push('missing_date');
      else if (!work_date) errors.push('invalid_date');
      else if (work_date > today) errors.push('future_date');
      const rider_code = cellToString(get(r, 'rider_code')) ?? '';
      if (!rider_code) errors.push('missing_rider_id');
      else if (!knownRiders.has(rider_code)) errors.push('unknown_rider');
      const oc = parseCount(get(r, 'orders_completed'));
      if (oc === 'invalid' || oc === null) errors.push('invalid_orders');
      const cx = parseCount(get(r, 'orders_cancelled'));
      if (cx === 'invalid') errors.push('invalid_cancelled');
      const wh = parseHours(get(r, 'working_hours'));
      const ah = parseHours(get(r, 'actual_hours'));
      if (wh === 'invalid' || ah === 'invalid') errors.push('invalid_hours');
      if (wh === null && ah === null) warnings.push('no_hours');
      const key = `${rider_code}|${work_date}`;
      if (rider_code && work_date) {
        if (existingKeys.has(key)) errors.push('already_exists');
        else if (seen.has(key)) errors.push('duplicate_in_file');
        seen.add(key);
      }
      return {
        line, work_date, rider_code,
        orders_completed: typeof oc === 'number' ? oc : 0,
        orders_cancelled: typeof cx === 'number' ? cx : 0,
        working_hours: typeof wh === 'number' ? wh : null,
        actual_hours: typeof ah === 'number' ? ah : null,
        errors, warnings,
      };
    });
}
