import { describe, expect, it } from 'vitest';
import { autoDetect, buildRows, summarise, toCsv } from '../riderImport';

// Fictional test data only.
const headers = ['Rider ID', 'English Name', 'Arabic Name', 'Bank', 'IBAN', 'Iqama Number', 'Shift'];
const SA1 = 'SA' + '1'.repeat(22);
const SA2 = 'SA' + '2'.repeat(22);

describe('autoDetect', () => {
  it('maps the standard rider headers', () => {
    expect(autoDetect(headers)).toEqual({ rider_code: 0, full_name: 1, full_name_ar: 2, bank_name: 3, iban: 4, national_id: 5 });
  });
  it('understands Arabic headers', () => {
    expect(autoDetect(['رقم المندوب', 'الاسم', 'رقم الإقامة'])).toMatchObject({ rider_code: 0, full_name_ar: 1, national_id: 2 });
  });
});

describe('buildRows', () => {
  const m = autoDetect(headers);
  const body = [
    [1000001, 'Test One', 'تجربة', 'Test Bank', SA1, '2000000001', 'AM'],
    [1000002, 'Test Two', null, null, SA1, null, null],          // shared IBAN, no bank, no iqama
    [1000001, 'Dup', null, null, null, '2000000003', null],     // duplicate id in file
    [1000004, '', null, null, 'SA12', '99', null],               // missing name, bad iban, bad iqama
    [1000005, 'Exists', null, null, null, '2000000005', null],   // already in DB
    [null, null, null, null, null, null, null],                  // blank row ignored
    [1000006, 'Six', null, 'Bank', SA2, 1000000006, null],       // numeric iqama
  ];
  const rows = buildRows(headers, body, m, new Set(['1000005']));
  const byLine = (l: number) => rows.find((r) => r.line === l)!;

  it('keeps IDs as integer strings and stores unmapped columns', () => {
    expect(byLine(2).row.rider_code).toBe('1000001');
    expect(byLine(2).row.extra).toEqual({ Shift: 'AM' });
    expect(byLine(8).row.national_id).toBe('1000000006');
  });
  it('flags errors and warnings', () => {
    expect(byLine(2).errors).toEqual([]);
    expect(byLine(2).warnings).toEqual(['shared_iban']);
    expect(byLine(3).warnings).toEqual(expect.arrayContaining(['shared_iban', 'missing_iqama', 'bank_missing']));
    expect(byLine(3).row.needs_review).toBe(true);
    expect(byLine(4).errors).toContain('duplicate_in_file');
    expect(byLine(5).errors).toEqual(expect.arrayContaining(['missing_name', 'invalid_iban']));
    expect(byLine(5).warnings).toContain('invalid_iqama');
    expect(byLine(6).errors).toContain('already_exists');
  });
  it('ignores blank rows and summarises', () => {
    expect(rows).toHaveLength(6);
    expect(summarise(rows)).toEqual({ total: 6, ready: 3, withWarnings: 2, errors: 3, duplicates: 2 });
  });
});

describe('toCsv', () => {
  it('escapes and adds a BOM', () => {
    expect(toCsv(['a', 'b'], [['x,y', 'q"z']])).toBe('\uFEFFa,b\r\n"x,y","q""z"');
  });
});
