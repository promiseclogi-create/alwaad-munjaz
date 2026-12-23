// chart tokens (brand orange validated as a single-series colour on white)
export const SERIES = '#F55B01';
export const GRID = '#E7E5E1';
export const AXIS = '#8F8D88';

export interface RiderRow { id: string; rider_code: string; full_name: string; full_name_ar: string | null; city_id: string | null; employment_status: string }

export const n = (v: unknown) => Number(v ?? 0);
export const fmtInt = (v: number) => Math.round(v).toLocaleString('en');
export const fmt1 = (v: number) => v.toLocaleString('en', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
export const ratio = (a: number, b: number) => (b > 0 ? a / b : 0);
