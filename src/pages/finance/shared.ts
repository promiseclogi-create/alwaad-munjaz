import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';

export interface Category { id: string; kind: 'income' | 'expense'; name_ar: string; name_en: string; is_active: boolean; sort_order: number }
export interface MoneyAccount { id: string; name: string; kind: 'bank' | 'cash'; opening_balance: number; opening_date: string; is_active: boolean; notes: string | null }
export interface Ref { id: string; name_ar: string; name_en: string }

export const sar = (v: number | null | undefined) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

export function useCategories() {
  return useQuery({ queryKey: ['finance-categories'], queryFn: async () => {
    const { data, error } = await supabase.from('finance_categories').select('*').order('sort_order').order('name_en'); if (error) throw error;
    return data as Category[];
  } });
}
export function useMoneyAccounts() {
  return useQuery({ queryKey: ['finance-accounts'], queryFn: async () => {
    const { data, error } = await supabase.from('finance_accounts').select('*').order('name'); if (error) throw error;
    return (data as MoneyAccount[]).map((a) => ({ ...a, opening_balance: Number(a.opening_balance) }));
  } });
}
export function useRefs(table: 'cities' | 'delivery_platforms') {
  return useQuery({ queryKey: [`${table}-refs`], queryFn: async () => (await supabase.from(table).select('id,name_ar,name_en').order('name_en')).data as Ref[] ?? [] });
}

/** Upload a receipt or invoice to the private finance bucket; returns its storage path. */
export async function uploadFinanceFile(folder: 'income' | 'expenses', recordId: string, file: File) {
  const safe = file.name.replace(/[^\w.-]+/g, '_').slice(-80);
  const path = `${folder}/${recordId}/${Date.now()}-${safe}`;
  const { error } = await supabase.storage.from('finance').upload(path, file, { upsert: false });
  if (error) throw error;
  return path;
}
export async function openFinanceFile(path: string) {
  const { data, error } = await supabase.storage.from('finance').createSignedUrl(path, 120);
  if (error) throw error;
  window.open(data.signedUrl, '_blank', 'noopener');
}
