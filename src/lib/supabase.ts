import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/** True when the public Supabase settings are present in the build. */
export const supabaseConfigured = Boolean(url && anonKey);

// The anon key is public by design; all access control is enforced by RLS.
export const supabase = createClient(url ?? 'http://localhost', anonKey ?? 'missing', {
  auth: { persistSession: true, autoRefreshToken: true },
});

const LOGIN_DOMAIN = (import.meta.env.VITE_LOGIN_EMAIL_DOMAIN as string | undefined) ?? 'accounts.alwaad-munjaz.local';

/** Users sign in with a username (or Account ID) or an email address. */
export function loginIdentifierToEmail(identifier: string): string {
  const v = identifier.trim().toLowerCase();
  return v.includes('@') ? v : `${v}@${LOGIN_DOMAIN}`;
}

/** Calls the admin-users edge function with the current user's session. */
export async function adminUsers<T = unknown>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('admin-users', { body });
  if (error) {
    let code = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx) code = (await ctx.json()).error ?? code;
    } catch { /* keep generic message */ }
    throw new Error(code);
  }
  return data as T;
}
