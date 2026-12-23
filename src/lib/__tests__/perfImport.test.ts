import { describe, expect, it } from 'vitest';
import { autoDetectPerf, buildPerfRows, parseDate, parseHours } from '../perfImport';

describe('parsers', () => {
  it('parses dates', () => {
    expect(parseDate('2026-12-01')).toBe('2026-12-01');
    expect(parseDate('01/12/2026')).toBe('2026-12-01');
    expect(parseDate('31/02/2026')).toBeNull();
    expect(parseDate(new Date(Date.UTC(2026, 11, 5)))).toBe('2026-12-05');
    expect(parseDate(46357)).toBe('2026-12-01');
    expect(parseDate('hello')).toBeNull();
  });
  it('parses hours', () => {
    expect(parseHours(7.5)).toBe(7.5);
    expect(parseHours('7:30')).toBe(7.5);
    expect(parseHours('08:15:00')).toBe(8.25);
    expect(parseHours('25')).toBe('invalid');
    expect(parseHours('')).toBeNull();
  });
});

describe('buildPerfRows', () => {
  const headers = ['Date', 'Rider ID', 'Orders', 'Actual Hours'];
  const m = autoDetectPerf(headers);
  it('detects columns', () => expect(m).toEqual({ work_date: 0, rider_code: 1, orders_completed: 2, actual_hours: 3 }));
  const rows = buildPerfRows([
    ['2026-12-01', 1000001, 20, '8:00'],
    ['2026-12-01', 1000001, 5, 2],        // duplicate
    ['2026-12-02', 9999999, 3, 1],        // unknown rider
    ['2026-12-03', 1000002, -1, 30],      // bad orders + hours
    ['2026-12-01', 1000002, 4, 4],        // exists in DB
    ['2027-01-05', 1000001, 1, 1],        // future
    ['2026-12-04', 1000002, 9, null],     // no hours -> warning
  ], m, new Set(['1000001', '1000002']), new Set(['1000002|2026-12-01']), '2026-12-23');
  it('validates', () => {
    expect(rows[0]).toMatchObject({ work_date: '2026-12-01', rider_code: '1000001', orders_completed: 20, actual_hours: 8, errors: [] });
    expect(rows[1].errors).toEqual(['duplicate_in_file']);
    expect(rows[2].errors).toEqual(['unknown_rider']);
    expect(rows[3].errors).toEqual(expect.arrayContaining(['invalid_orders', 'invalid_hours']));
    expect(rows[4].errors).toEqual(['already_exists']);
    expect(rows[5].errors).toEqual(['future_date']);
    expect(rows[6]).toMatchObject({ errors: [], warnings: ['no_hours'] });
  });
});
