// Pure helpers for the rider Data Import flow: column detection, mapping,
// normalisation and validation. Kept free of React/Supabase so it is unit-tested.

export type CellValue = string | number | boolean | Date | null | undefined;

export const RIDER_FIELDS = [
  { key: 'rider_code', required: true, synonyms: ['rider id', 'riderid', 'rider code', 'rider number', 'rider no', 'id', 'رقم المندوب', 'رقم السائق', 'المعرف'] },
  { key: 'full_name', required: true, synonyms: ['english name', 'name', 'full name', 'name en', 'rider name', 'الاسم بالانجليزي', 'الاسم الإنجليزي'] },
  { key: 'full_name_ar', required: false, synonyms: ['arabic name', 'name ar', 'الاسم', 'الاسم بالعربي', 'الاسم العربي'] },
  { key: 'national_id', required: false, synonyms: ['iqama number', 'iqama', 'iqama no', 'national id', 'id number', 'رقم الإقامة', 'رقم الاقامة', 'الهوية', 'رقم الهوية'] },
  { key: 'phone', required: false, synonyms: ['phone', 'mobile', 'phone number', 'mobile number', 'الجوال', 'رقم الجوال', 'الهاتف'] },
  { key: 'nationality', required: false, synonyms: ['nationality', 'الجنسية'] },
  { key: 'bank_name', required: false, synonyms: ['bank', 'bank name', 'البنك', 'اسم البنك'] },
  { key: 'iban', required: false, synonyms: ['iban', 'iban number', 'الآيبان', 'الايبان', 'رقم الآيبان'] },
] as const;

export type RiderField = (typeof RIDER_FIELDS)[number]['key'];
export type Mapping = Partial<Record<RiderField, number>>; // field -> column index

const norm = (s: string) => s.toLowerCase().replace(/[\s_\-./]+/g, ' ').trim();

/** Guesses which column holds which field from the header row. */
export function autoDetect(headers: string[]): Mapping {
  const m: Mapping = {};
  const used = new Set<number>();
  for (const f of RIDER_FIELDS) {
    const idx = headers.findIndex((h, i) => !used.has(i) && (f.synonyms as readonly string[]).includes(norm(h)));
    if (idx >= 0) { m[f.key] = idx; used.add(idx); }
  }
  return m;
}

export function cellToString(v: CellValue): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  // integers from Excel (IDs, Iqama) must not get a decimal point
  if (typeof v === 'number') return Number.isInteger(v) ? v.toFixed(0) : String(v);
  const s = String(v).trim();
  return s === '' ? null : s;
}

export interface RiderRow {
  rider_code: string;
  full_name: string;
  full_name_ar: string | null;
  national_id: string | null;
  phone: string | null;
  nationality: string | null;
  bank_name: string | null;
  iban: string | null;
  needs_review: boolean;
  review_notes: string | null;
  extra: Record<string, string>;
}

export type IssueCode =
  | 'missing_rider_id' | 'invalid_rider_id' | 'missing_name' | 'duplicate_in_file' | 'already_exists'
  | 'invalid_iban' | 'missing_iqama' | 'invalid_iqama' | 'duplicate_iqama' | 'shared_iban' | 'bank_missing';

export interface ValidatedRow {
  line: number; // 1-based line in the sheet (header = 1)
  row: RiderRow;
  errors: IssueCode[];
  warnings: IssueCode[];
}

export const ERROR_CODES: IssueCode[] = ['missing_rider_id', 'invalid_rider_id', 'missing_name', 'duplicate_in_file', 'already_exists', 'invalid_iban'];

/** Builds normalised rows and flags problems. Never drops a row silently. */
export function buildRows(headers: string[], body: CellValue[][], mapping: Mapping, existingCodes: Set<string>): ValidatedRow[] {
  const mappedCols = new Set(Object.values(mapping));
  const get = (r: CellValue[], f: RiderField) => (mapping[f] === undefined ? null : cellToString(r[mapping[f]!]));

  const rows: ValidatedRow[] = body
    .map((r, i) => ({ r, line: i + 2 }))
    .filter(({ r }) => r.some((c) => cellToString(c) !== null))
    .map(({ r, line }) => {
      const extra: Record<string, string> = {};
      headers.forEach((h, i) => { if (!mappedCols.has(i)) { const v = cellToString(r[i]); if (v) extra[h || `col_${i + 1}`] = v; } });
      const iban = get(r, 'iban')?.replace(/\s+/g, '').toUpperCase() ?? null;
      return {
        line,
        errors: [], warnings: [],
        row: {
          rider_code: get(r, 'rider_code') ?? '',
          full_name: get(r, 'full_name') ?? '',
          full_name_ar: get(r, 'full_name_ar'),
          national_id: get(r, 'national_id'),
          phone: get(r, 'phone'),
          nationality: get(r, 'nationality'),
          bank_name: get(r, 'bank_name'),
          iban,
          needs_review: false,
          review_notes: null,
          extra,
        },
      };
    });

  const count = (vals: (string | null)[]) => {
    const c = new Map<string, number>();
    vals.forEach((v) => { if (v) c.set(v, (c.get(v) ?? 0) + 1); });
    return c;
  };
  const iqamaCount = count(rows.map((x) => x.row.national_id));
  const ibanCount = count(rows.map((x) => x.row.iban));
  const seenCode = new Set<string>();

  for (const v of rows) {
    const { row } = v;
    if (!row.rider_code) v.errors.push('missing_rider_id');
    else if (!/^[A-Za-z0-9._-]{3,40}$/.test(row.rider_code)) v.errors.push('invalid_rider_id');
    else if (existingCodes.has(row.rider_code)) v.errors.push('already_exists');
    else if (seenCode.has(row.rider_code)) v.errors.push('duplicate_in_file');
    if (row.rider_code) seenCode.add(row.rider_code);
    if (!row.full_name) v.errors.push('missing_name');
    if (row.iban && !/^SA\d{22}$/.test(row.iban)) v.errors.push('invalid_iban');

    if (!row.national_id) v.warnings.push('missing_iqama');
    else if (!/^[12]\d{9}$/.test(row.national_id)) v.warnings.push('invalid_iqama');
    else if ((iqamaCount.get(row.national_id) ?? 0) > 1) v.warnings.push('duplicate_iqama');
    if (row.iban && (ibanCount.get(row.iban) ?? 0) > 1) v.warnings.push('shared_iban');
    if (row.iban && !row.bank_name) v.warnings.push('bank_missing');

    // warnings that need a human look are carried into the rider record
    const review = v.warnings.filter((w) => w !== 'bank_missing');
    if (review.length) { row.needs_review = true; row.review_notes = review.join(', '); }
  }
  return rows;
}

export function summarise(rows: ValidatedRow[]) {
  return {
    total: rows.length,
    ready: rows.filter((r) => !r.errors.length).length,
    withWarnings: rows.filter((r) => !r.errors.length && r.warnings.length).length,
    errors: rows.filter((r) => r.errors.length).length,
    duplicates: rows.filter((r) => r.errors.includes('duplicate_in_file') || r.errors.includes('already_exists')).length,
  };
}

/** CSV with a UTF-8 BOM so Excel shows Arabic correctly. */
export function toCsv(header: string[], lines: (string | null)[][]): string {
  const esc = (v: string | null) => {
    const s = v ?? '';
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\uFEFF' + [header, ...lines].map((l) => l.map(esc).join(',')).join('\r\n');
}
