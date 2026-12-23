import { describe, expect, it } from 'vitest';
import { eachDay, presetRange } from '../dateRange';

const now = new Date(2026, 11, 23); // Wed 23 Dec 2026
describe('presetRange', () => {
  it('computes ranges', () => {
    expect(presetRange('today', now)).toEqual({ from: '2026-12-23', to: '2026-12-23' });
    expect(presetRange('this_week', now)).toEqual({ from: '2026-12-20', to: '2026-12-23' });
    expect(presetRange('last_month', now)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(presetRange('this_quarter', now)).toEqual({ from: '2026-10-01', to: '2026-12-23' });
    expect(presetRange('last7', now)).toEqual({ from: '2026-12-17', to: '2026-12-23' });
  });
  it('lists days inclusive across month ends', () => {
    expect(eachDay('2026-02-27', '2026-03-02')).toEqual(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02']);
  });
});
