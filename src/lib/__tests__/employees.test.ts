import { describe, expect, it } from 'vitest';
import { docState, isValidSaudiId, nextEmployeeCode } from '../employees';

describe('employees helpers', () => {
  it('document state', () => {
    expect(docState(null, '2026-12-23')).toBe('missing');
    expect(docState('2026-12-22', '2026-12-23')).toBe('expired');
    expect(docState('2027-01-20', '2026-12-23')).toBe('soon');
    expect(docState('2027-02-21', '2026-12-23')).toBe('soon');
    expect(docState('2027-02-22', '2026-12-23')).toBe('ok');
  });
  it('next code', () => {
    expect(nextEmployeeCode([])).toBe('EMP-001');
    expect(nextEmployeeCode(['EMP-007', 'EMP-012', 'X'])).toBe('EMP-013');
    expect(nextEmployeeCode(['A99'])).toBe('A100');
  });
  it('saudi id', () => {
    expect(isValidSaudiId('2123456789')).toBe(true);
    expect(isValidSaudiId('3123456789')).toBe(false);
  });
});
