export interface SalarySystem { id: string; code: string; name_ar: string; name_en: string; uses_distance: boolean; overflow_rule: string; is_active: boolean; notes: string | null; source_file: string | null; exempt_categories?: string[] }
export interface SalaryBand { id: string; system_id: string; sort_order: number; name_ar: string; name_en: string; min_km: number | null; max_km: number | null; max_inclusive: boolean }
export interface Assignment { id: string; rider_id: string; system_id: string; effective_from: string; effective_to: string | null }
export interface Period { id: string; month: string; status: 'draft' | 'calculated' | 'approved' | 'paid'; notes: string | null; calculated_at: string | null; approved_at: string | null }
export interface Line {
  id: string; period_id: string; rider_id: string; system_id: string | null; band_id: string | null; orders: number; avg_distance_km: number | null;
  base_amount: number | null; additions: number; deductions: number; net_amount: number; issue: string | null; notes: string | null;
  orders_override?: number | null; daily_orders?: number | null; warning?: string | null;
  approved_at?: string | null; released_at?: string | null; transfer_status?: 'transferred' | 'not_transferred'; transfer_note?: string | null;
}
export interface RiderLite { id: string; rider_code: string; full_name: string; full_name_ar: string | null; city_id: string | null; employment_status: string }

export const money = (v: number | null | undefined) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const monthLabel = (m: string, lang: string) => new Date(m + 'T00:00:00').toLocaleDateString(lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { month: 'long', year: 'numeric' });
