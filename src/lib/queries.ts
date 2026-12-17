import { useQuery } from '@tanstack/react-query';
import { supabase } from './supabase';
import { parsePgArray } from './pgArray';
import type { ModuleDef, PermissionAction, Profile, Role } from './types';

export function useModules() {
  return useQuery({
    queryKey: ['modules'],
    staleTime: Infinity,
    queryFn: async () => {
      const { data, error } = await supabase.from('modules').select('*').order('sort_order');
      if (error) throw error;
      return (data ?? []).map((m) => ({ ...m, actions: parsePgArray<PermissionAction>(m.actions) })) as ModuleDef[];
    },
  });
}

export function useRoles() {
  return useQuery({
    queryKey: ['roles'],
    queryFn: async () => {
      const { data, error } = await supabase.from('roles').select('*').order('created_at');
      if (error) throw error;
      return data as Role[];
    },
  });
}

export function useProfiles() {
  return useQuery({
    queryKey: ['profiles'],
    queryFn: async () => {
      const { data, error } = await supabase.from('profiles').select('*').order('created_at', { ascending: false });
      if (error) throw error;
      return data as Profile[];
    },
  });
}

export function useEffectivePermissions(userId: string | null) {
  return useQuery({
    queryKey: ['effective', userId],
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('user_effective_permissions', { p_user: userId });
      if (error) throw error;
      return (data ?? []) as { module_key: string; action: PermissionAction }[];
    },
  });
}
