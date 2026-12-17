import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { Alert, Button, Field, Logo } from '../components/ui';

export default function ChangePassword() {
  const { t } = useTranslation();
  const { refresh, signOut } = useAuth();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (pw.length < 8) return setError(t('auth.passwordTooShort'));
    if (pw !== pw2) return setError(t('auth.passwordMismatch'));
    setBusy(true);
    const { error: err } = await supabase.auth.updateUser({ password: pw });
    if (err) { setBusy(false); return setError(err.message); }
    await supabase.rpc('complete_password_change');
    await refresh();
    setBusy(false);
  };

  return (
    <div className="min-h-full flex items-center justify-center p-6">
      <div className="card w-full max-w-md p-8">
        <Logo className="h-14 mb-6" />
        <h1 className="text-xl font-semibold">{t('auth.changePassword')}</h1>
        <p className="text-sm text-ink-2 mt-1 mb-6">{t('auth.changePasswordHint')}</p>
        <form onSubmit={submit} className="space-y-4">
          <Field label={t('auth.newPassword')}><input className="input" dir="ltr" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
          <Field label={t('auth.confirmPassword')}><input className="input" dir="ltr" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
          {error && <Alert>{error}</Alert>}
          <div className="flex gap-2">
            <Button type="submit" loading={busy} className="flex-1" icon={<KeyRound className="size-4" />}>{t('auth.save')}</Button>
            <Button type="button" variant="secondary" onClick={() => void signOut()}>{t('auth.signOut')}</Button>
          </div>
        </form>
      </div>
    </div>
  );
}
