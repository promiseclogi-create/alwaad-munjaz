// Pure helpers for importing daily rider performance (orders + hours).
import { iso } from './dateRange';
import { cellToString, type CellValue } from './riderImport';

export const PERF_FIELDS = [
  { key: 'work_date', required: false, synonyms: ['date', 'day', 'work date', 'order date', 'التاريخ', 'اليوم'] },
  { key: 'rider_code', required: true, synonyms: ['rider id', 'riderid', 'rider code', 'driver id', 'courier id', 'id', 'رقم المندوب', 'رقم السائق'] },
  { key: 'orders_completed', required: false, synonyms: ['orders', 'completed orders', 'delivered orders', 'delivered', 'total orders', 'completed deliveries', 'deliveries', 'delivered deliveries', 'الطلبات', 'الطلبات المكتملة', 'عدد الطلبات'] },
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

export type PerfKind = 'orders' | 'hours' | 'combined';

/** Which file this is, judged by its columns (HungerStation sends one file per measure). */
export function detectKind(m: PerfMapping): PerfKind {
  const ord = m.orders_completed !== undefined;
  const hrs = m.actual_hours !== undefined || m.working_hours !== undefined;
  if (ord && hrs) return 'combined';
  return hrs ? 'hours' : 'orders';
}

/** Columns that must be mapped for a file kind (the date can come from the report-date picker). */
export function requiredFields(kind: PerfKind, hasReportDate: boolean): PerfField[] {
  const f: PerfField[] = ['rider_code'];
  if (!hasReportDate) f.push('work_date');
  if (kind !== 'hours') f.push('orders_completed');
  if (kind === 'hours') f.push('actual_hours');
  return f;
}

export type PerfIssue = 'missing_date' | 'invalid_date' | 'future_date' | 'missing_rider_id' | 'unknown_rider' | 'invalid_orders'
  | 'invalid_cancelled' | 'invalid_hours' | 'missing_hours' | 'no_hours' | 'merged_rows';

export interface PerfRow {
  line: number; lines: number[]; work_date: string | null; rider_code: string;
  orders_completed: number | null; orders_cancelled: number | null; working_hours: number | null; actual_hours: number | null;
  errors: PerfIssue[]; warnings: PerfIssue[];
}

const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.round((a + b) * 100) / 100);

/**
 * Parses rows. Values for measures that the file kind does not carry are null.
 * Several valid rows for the same rider and day (e.g. one per shift) are added
 * together into one row and marked merged_rows, so the admin sees it.
 */
export function buildPerfRows(body: CellValue[][], m: PerfMapping, kind: PerfKind, reportDate: string | null,
  knownRiders: Set<string>, today = iso(new Date())): PerfRow[] {
  const get = (r: CellValue[], f: PerfField) => (m[f] === undefined ? null : r[m[f]!]);
  const useOrd = kind !== 'hours'; const useHrs = kind !== 'orders';
  const parsed: PerfRow[] = body
    .map((r, i) => ({ r, line: i + 2 }))
    .filter(({ r }) => r.some((c) => cellToString(c) !== null))
    .map(({ r, line }) => {
      const errors: PerfIssue[] = []; const warnings: PerfIssue[] = [];
      let work_date: string | null;
      if (m.work_date !== undefined) {
        const raw = get(r, 'work_date');
        work_date = parseDate(raw);
        if (cellToString(raw) === null) { work_date = reportDate; if (!work_date) errors.push('missing_date'); }
        else if (!work_date) errors.push('invalid_date');
      } else {
        work_date = reportDate;
        if (!work_date) errors.push('missing_date');
      }
      if (work_date && work_date > today) errors.push('future_date');
      const rider_code = cellToString(get(r, 'rider_code')) ?? '';
      if (!rider_code) errors.push('missing_rider_id');
      else if (!knownRiders.has(rider_code)) errors.push('unknown_rider');
      let oc: number | null = null; let cx: number | null = null; let wh: number | null = null; let ah: number | null = null;
      if (useOrd) {
        const o = parseCount(get(r, 'orders_completed'));
        if (o === 'invalid' || (o === null && kind === 'orders')) errors.push('invalid_orders'); else oc = o;
        const c = parseCount(get(r, 'orders_cancelled'));
        if (c === 'invalid') errors.push('invalid_cancelled'); else cx = c;
      }
      if (useHrs) {
        const w = parseHours(get(r, 'working_hours')); const a = parseHours(get(r, 'actual_hours'));
        if (w === 'invalid' || a === 'invalid') errors.push('invalid_hours');
        else {
          wh = w; ah = a;
          if (kind === 'hours' && a === null) errors.push('missing_hours');
          if (kind === 'combined' && a === null && w === null) warnings.push('no_hours');
        }
      }
      return { line, lines: [line], work_date, rider_code, orders_completed: oc, orders_cancelled: cx, working_hours: wh, actual_hours: ah, errors, warnings };
    });

  const out: PerfRow[] = []; const byKey = new Map<string, PerfRow>();
  for (const row of parsed) {
    if (row.errors.length) { out.push(row); continue; }
    const key = `${row.rider_code}|${row.work_date}`;
    const first = byKey.get(key);
    if (!first) { byKey.set(key, row); out.push(row); continue; }
    first.lines.push(row.line);
    first.orders_completed = add(first.orders_completed, row.orders_completed);
    first.orders_cancelled = add(first.orders_cancelled, row.orders_cancelled);
    first.working_hours = add(first.working_hours, row.working_hours);
    first.actual_hours = add(first.actual_hours, row.actual_hours);
    if (!first.warnings.includes('merged_rows')) first.warnings.push('merged_rows');
    if ((first.actual_hours ?? 0) > 24 || (first.working_hours ?? 0) > 24) first.errors.push('invalid_hours');
  }
  return out;
}

export type Existing = Pick<PerfRow, 'orders_completed' | 'orders_cancelled' | 'working_hours' | 'actual_hours'>;
export type MergeStatus = 'new' | 'fill' | 'same' | 'conflict';

/** Mirrors public.import_performance so the preview says what the import will do. */
export function mergeStatus(row: Existing, kind: PerfKind, cur: Existing | undefined): MergeStatus {
  if (!cur) return 'new';
  const cols: (keyof Existing)[] = [
    ...(kind !== 'hours' ? (['orders_completed', 'orders_cancelled'] as const) : []),
    ...(kind !== 'orders' ? (['actual_hours', 'working_hours'] as const) : []),
  ];
  const num = (v: number | null) => (v === null ? null : Number(v));
  if (cols.some((c) => num(cur[c]) !== null && row[c] !== null && num(cur[c]) !== row[c])) return 'conflict';
  if (cols.some((c) => cur[c] === null && row[c] !== null)) return 'fill';
  return 'same';
}

export type JoinWarning = 'not_in_orders_file' | 'not_in_hours_file';
export interface JoinedRow extends Existing { key: string; rider_code: string; work_date: string; warnings: (PerfIssue | JoinWarning)[] }

/**
 * Joins the valid rows of the orders file and the hours file into one row per
 * rider and day. When both files are given, a rider found in only one of them is
 * flagged so the admin can spot a missing file row.
 */
export function joinFiles(orders: PerfRow[] | null, hours: PerfRow[] | null): JoinedRow[] {
  const out = new Map<string, JoinedRow>();
  const take = (rows: PerfRow[] | null, src: 'orders' | 'hours') => {
    (rows ?? []).filter((r) => !r.errors.length).forEach((r) => {
      const key = `${r.rider_code}|${r.work_date}`;
      const j = out.get(key) ?? { key, rider_code: r.rider_code, work_date: r.work_date!, orders_completed: null, orders_cancelled: null, working_hours: null, actual_hours: null, warnings: [] };
      if (src === 'orders') { j.orders_completed = r.orders_completed; j.orders_cancelled = r.orders_cancelled; }
      else { j.working_hours = r.working_hours; j.actual_hours = r.actual_hours; }
      r.warnings.forEach((w) => { if (!j.warnings.includes(w)) j.warnings.push(w); });
      out.set(key, j);
    });
  };
  take(orders, 'orders'); take(hours, 'hours');
  const ordKeys = new Set((orders ?? []).filter((r) => !r.errors.length).map((r) => `${r.rider_code}|${r.work_date}`));
  const hrsKeys = new Set((hours ?? []).filter((r) => !r.errors.length).map((r) => `${r.rider_code}|${r.work_date}`));
  if (orders && hours) out.forEach((j) => {
    if (!ordKeys.has(j.key)) j.warnings.push('not_in_orders_file');
    if (!hrsKeys.has(j.key)) j.warnings.push('not_in_hours_file');
  });
  return [...out.values()];
}
