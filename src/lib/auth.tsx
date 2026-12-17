import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase, loginIdentifierToEmail } from './supabase';
import type { PermissionAction, Profile } from './types';

interface AuthState {
  loading: boolean;
  session: Session | null;
  profile: Profile | null;
  permissions: Set<string>;
  can: (module: string, action?: PermissionAction) => boolean;
  signIn: (identifier: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

const key = (m: string, a: string) => `${m}:${a}`;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [permissions, setPermissions] = useState<Set<string>>(new Set());

  const loadUser = useCallback(async (s: Session | null) => {
    if (!s) {
      setProfile(null);
      setPermissions(new Set());
      return;
    }
    const [{ data: prof }, { data: perms }] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', s.user.id).maybeSingle(),
      supabase.rpc('my_permissions'),
    ]);
    setProfile((prof as Profile) ?? null);
    setPermissions(new Set(((perms as { module_key: string; action: string }[]) ?? []).map((p) => key(p.module_key, p.action))));
  }, []);

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      setSession(data.session);
      await loadUser(data.session);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
      // defer: Supabase recommends not awaiting other calls inside the callback
      setTimeout(() => { void loadUser(s); }, 0);
    });
    return () => { active = false; sub.subscription.unsubscribe(); };
  }, [loadUser]);

  const signIn = useCallback(async (identifier: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: loginIdentifierToEmail(identifier),
      password,
    });
    if (error) throw new Error(error.message.toLowerCase().includes('banned') ? 'account_inactive' : 'invalid_credentials');
    const { data: prof, error: profErr } = await supabase.from('profiles').select('status').eq('id', data.user.id).maybeSingle();
    if (profErr || !prof || prof.status !== 'active') {
      await supabase.auth.signOut();
      if (profErr) { console.error('profile read failed', profErr); throw new Error('profile_unreadable'); }
      throw new Error(!prof ? 'profile_missing' : prof.status === 'pending' ? 'account_pending' : 'account_inactive');
    }
    await supabase.rpc('record_login');
  }, []);

  const signOut = useCallback(async () => { await supabase.auth.signOut(); }, []);
  const refresh = useCallback(() => loadUser(session), [loadUser, session]);

  const value = useMemo<AuthState>(() => ({
    loading, session, profile, permissions,
    can: (module, action = 'view') => permissions.has(key(module, action)),
    signIn, signOut, refresh,
  }), [loading, session, profile, permissions, signIn, signOut, refresh]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
