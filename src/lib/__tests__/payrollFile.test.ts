import { describe, expect, it } from 'vitest';
import { canonicalCategory, planColumns, readPayrollFile } from '../payrollFile';

describe('payroll file', () => {
  const headers = ['Rider ID', 'Name', 'Orders', 'Bonus', 'Car rent', 'Fuel', 'Traffic fine'];
  const body = [[1001, 'A', 420, 100, 900, 150, ''], [1002, 'B', 300, '', 900, 0, 50], [9999, 'X', 1, 0, 0, 0, 0], [1001, 'A', 1, 0, 0, 0, 0]];
  const plan = planColumns(headers, body);
  it('guesses columns', () => {
    expect(plan.map((p) => p.role)).toEqual(['rider', 'ignore', 'orders', 'bonus', 'deduction', 'deduction', 'deduction']);
    expect(plan.map((p) => p.category).slice(4)).toEqual(['car_rent', 'fuel', 'Traffic fine']);
    expect(canonicalCategory('بنزين')).toBe('fuel');
  });
  it('reads rows', () => {
    const rows = readPayrollFile(body, plan, new Set(['1001', '1002']));
    expect(rows[0]).toMatchObject({ rider_code: '1001', orders: 420, errors: [] });
    expect(rows[0].adjustments).toEqual([
      { kind: 'bonus', category: 'bonus', label: 'Bonus', amount: 100 },
      { kind: 'deduction', category: 'car_rent', label: 'Car rent', amount: 900 },
      { kind: 'deduction', category: 'fuel', label: 'Fuel', amount: 150 },
    ]);
    expect(rows[1].adjustments.map((a) => a.category)).toEqual(['car_rent', 'Traffic fine']);
    expect(rows[2].errors).toEqual(['unknown_rider']);
    expect(rows[3].errors).toEqual(['duplicate_rider']);
  });
});
