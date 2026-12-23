import { describe, expect, it } from 'vitest';
import { autoDetectPerf, buildPerfRows, detectKind, joinFiles, mergeStatus, parseDate, parseHours, requiredFields } from '../perfImport';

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

describe('HungerStation two-file import', () => {
  const known = new Set(['4416864', '2448124']);
  it('recognises the orders file by its columns', () => {
    const m = autoDetectPerf(['Rider Id', 'Completed Deliveries']);
    expect(m).toEqual({ rider_code: 0, orders_completed: 1 });
    expect(detectKind(m)).toBe('orders');
    expect(requiredFields('orders', true)).toEqual(['rider_code', 'orders_completed']);
    const rows = buildPerfRows([[4416864, 24], [2448124, 18], [9999999, 3]], m, 'orders', '2026-12-22', known, '2026-12-23');
    expect(rows[0]).toMatchObject({ work_date: '2026-12-22', rider_code: '4416864', orders_completed: 24, actual_hours: null, errors: [] });
    expect(rows[2].errors).toEqual(['unknown_rider']);
  });
  it('recognises the hours file by its columns', () => {
    const m = autoDetectPerf(['Rider Id', 'Actual Working Hours']);
    expect(detectKind(m)).toBe('hours');
    const rows = buildPerfRows([[2448124, 16.49], [4416864, '']], m, 'hours', '2026-12-22', known, '2026-12-23');
    expect(rows[0]).toMatchObject({ actual_hours: 16.49, orders_completed: null, errors: [] });
    expect(rows[1].errors).toEqual(['missing_hours']);
  });
  it('needs a day when the file has no date column', () => {
    const m = autoDetectPerf(['Rider Id', 'Completed Deliveries']);
    expect(buildPerfRows([[4416864, 1]], m, 'orders', null, known)[0].errors).toEqual(['missing_date']);
    expect(buildPerfRows([[4416864, 1]], m, 'orders', '2027-02-01', known, '2026-12-23')[0].errors).toEqual(['future_date']);
  });
  it('adds together several rows for the same rider and day', () => {
    const m = autoDetectPerf(['Rider Id', 'Actual Working Hours']);
    const rows = buildPerfRows([[2448124, 4.5], [2448124, 3.25]], m, 'hours', '2026-12-22', known, '2026-12-23');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actual_hours: 7.75, lines: [2, 3], warnings: ['merged_rows'] });
  });
  it('reads a combined file with dates', () => {
    const m = autoDetectPerf(['Date', 'Rider ID', 'Orders', 'Actual Hours']);
    expect(detectKind(m)).toBe('combined');
    const rows = buildPerfRows([['2026-12-01', 4416864, 20, '8:00'], ['31/02/2026', 4416864, 1, 1]], m, 'combined', null, known, '2026-12-23');
    expect(rows[0]).toMatchObject({ work_date: '2026-12-01', orders_completed: 20, actual_hours: 8, errors: [] });
    expect(rows[1].errors).toEqual(['invalid_date']);
  });
});

describe('mergeStatus', () => {
  const row = { orders_completed: 15, orders_cancelled: null, working_hours: null, actual_hours: 9.5 };
  const empty = { orders_completed: null, orders_cancelled: null, working_hours: null, actual_hours: null };
  it('classifies', () => {
    expect(mergeStatus(row, 'orders', undefined)).toBe('new');
    expect(mergeStatus(row, 'hours', { ...empty, orders_completed: 15 })).toBe('fill');
    expect(mergeStatus(row, 'orders', { ...empty, orders_completed: 15 })).toBe('same');
    expect(mergeStatus(row, 'orders', { ...empty, orders_completed: 14 })).toBe('conflict');
    expect(mergeStatus(row, 'hours', { ...empty, orders_completed: 14, actual_hours: 9.5 })).toBe('same');
  });
});

describe('joinFiles', () => {
  const known = new Set(['1', '2', '3']);
  const ord = buildPerfRows([[1, 10], [2, 5], [9, 1]], autoDetectPerf(['Rider Id', 'Completed Deliveries']), 'orders', '2026-12-22', known, '2026-12-23');
  const hrs = buildPerfRows([[1, 8.5], [3, 2]], autoDetectPerf(['Rider Id', 'Actual Working Hours']), 'hours', '2026-12-22', known, '2026-12-23');
  it('joins both files per rider and day', () => {
    const j = joinFiles(ord, hrs);
    expect(j.find((r) => r.rider_code === '1')).toMatchObject({ orders_completed: 10, actual_hours: 8.5, warnings: [] });
    expect(j.find((r) => r.rider_code === '2')).toMatchObject({ orders_completed: 5, actual_hours: null, warnings: ['not_in_hours_file'] });
    expect(j.find((r) => r.rider_code === '3')).toMatchObject({ orders_completed: null, actual_hours: 2, warnings: ['not_in_orders_file'] });
    expect(j).toHaveLength(3); // unknown rider 9 stays out
  });
  it('works with one file only', () => {
    expect(joinFiles(ord, null).every((r) => !r.warnings.length)).toBe(true);
  });
});
