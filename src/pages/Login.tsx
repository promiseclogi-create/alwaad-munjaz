import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Languages, LogIn } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { supabaseConfigured } from '../lib/supabase';
import { Alert, Button, Field, Logo } from '../components/ui';

const YEAR = new Date().getFullYear();

export default function Login() {
  const { t, i18n } = useTranslation();
  const { session, profile, signIn } = useAuth();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (session && profile?.status === 'active') return <Navigate to="/" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signIn(identifier, password);
    } catch (err) {
      const code = (err as Error).message;
      setError(t(`auth.errors.${code}`, { defaultValue: t('auth.errors.generic') }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-full grid lg:grid-cols-2">
      <div className="flex flex-col justify-center px-6 py-12 sm:px-12 bg-surface-card">
        <div className="w-full max-w-sm mx-auto">
          <div className="flex justify-between items-start mb-10">
            <Logo className="h-20" />
            <button onClick={() => void i18n.changeLanguage(i18n.language === 'ar' ? 'en' : 'ar')}
              className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
              <Languages className="size-4" />{t('common.language')}
            </button>
          </div>
          <h1 className="text-2xl font-semibold">{t('auth.welcome')}</h1>
          <p className="text-sm text-ink-2 mt-1 mb-8">{t('auth.subtitle')}</p>
          {!supabaseConfigured && <div className="mb-4"><Alert tone="warning">{t('auth.notConfigured')}</Alert></div>}
          <form onSubmit={submit} className="space-y-4">
            <Field label={t('auth.identifier')}>
              <input className="input" dir="ltr" autoComplete="username" required value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
            </Field>
            <Field label={t('auth.password')}>
              <input className="input" dir="ltr" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" loading={busy} className="w-full" icon={<LogIn className="size-4 rtl:rotate-180" />}>{t('auth.signIn')}</Button>
          </form>
        </div>
      </div>
      <div className="hidden lg:flex flex-col justify-between bg-sidebar text-sidebar-text p-12 relative overflow-hidden">
        <div className="absolute -end-24 -top-24 size-80 rounded-full border-[40px] border-brand-500/15" />
        <div className="absolute -start-16 bottom-24 size-48 rounded-full border-[28px] border-white/5" />
        <div className="relative">
          <div className="h-1 w-12 bg-brand-500 rounded-full mb-6" />
          <h2 className="text-3xl font-semibold leading-snug text-white max-w-md">{t('app.fullName')}</h2>
          <p className="mt-3 text-sidebar-muted max-w-md">{t('app.tagline')}</p>
        </div>
        <p className="relative text-xs text-sidebar-muted">© {YEAR} {t('app.fullName')}</p>
      </div>
    </div>
  );
}
