import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Languages, LogOut, Menu, UserCircle2, Wallet, X } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { supabase } from '../lib/supabase';
import { Logo } from '../components/ui';
import { NAV } from './nav';

export default function AppShell() {
  const { t, i18n } = useTranslation();
  const { can, profile, signOut } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  const toggleLang = () => {
    const next = i18n.language === 'ar' ? 'en' : 'ar';
    void i18n.changeLanguage(next);
    void supabase.rpc('update_my_preferences', { p_lang: next });
  };

  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => can(i.module, 'view')) })).filter((g) => g.items.length);
  // riders always get their own salary statements (the data itself is guarded in the database)
  if (profile?.account_type === 'rider') groups.unshift({ key: 'mine', items: [{ key: 'mySalary', path: '/my-salary', icon: Wallet, module: '' }] });

  const sidebar = (
    <nav className="flex flex-col h-full bg-sidebar text-sidebar-text">
      <div className="flex items-center gap-3 px-4 h-16 border-b border-white/10">
        <Logo onDark className="h-10" />
        <div className="leading-tight min-w-0">
          <div className="text-sm font-semibold truncate">{t('app.name')}</div>
          <div className="text-[11px] text-sidebar-muted truncate">{t('app.tagline')}</div>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto py-3 [scrollbar-color:rgb(255_255_255/0.15)_transparent] [scrollbar-width:thin]">
        {groups.map((g) => (
          <div key={g.key} className="mb-3">
            <div className="px-5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-sidebar-muted">{t(`nav.${g.key}`)}</div>
            {g.items.map((item) => (
              <NavLink key={item.path} to={item.path} end={item.path === '/'} onClick={() => setMobileOpen(false)}
                className={({ isActive }) => clsx(
                  'relative flex items-center gap-3 mx-2 px-3 py-2 rounded-lg text-sm transition-colors',
                  isActive ? 'bg-sidebar-hover text-white font-medium' : 'text-sidebar-text/85 hover:bg-sidebar-hover hover:text-white',
                )}>
                {({ isActive }) => (<>
                  {isActive && <span className="absolute inset-y-1.5 start-0 w-1 rounded-full bg-brand-500" />}
                  <item.icon className={clsx('size-[18px] shrink-0', isActive ? 'text-brand-500' : 'text-sidebar-muted')} />
                  <span className="truncate">{t(`nav.${item.key}`)}</span>
                  {item.phase && <span className="ms-auto text-[10px] text-sidebar-muted">P{item.phase}</span>}
                </>)}
              </NavLink>
            ))}
          </div>
        ))}
      </div>
      <div className="px-4 py-3 border-t border-white/10 text-[11px] text-sidebar-muted">{t('app.fullName')}</div>
    </nav>
  );

  return (
    <div className="flex h-full">
      <aside className="hidden lg:block w-64 shrink-0">{sidebar}</aside>
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex">
          <div className="fixed inset-0 bg-ink/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative w-72 max-w-[85%]">{sidebar}</aside>
        </div>
      )}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 shrink-0 flex items-center gap-3 px-4 sm:px-6 bg-surface-card border-b border-line">
          <button className="lg:hidden text-ink-2" onClick={() => setMobileOpen((v) => !v)} aria-label="menu">
            {mobileOpen ? <X className="size-6" /> : <Menu className="size-6" />}
          </button>
          <div className="flex-1" />
          <button onClick={toggleLang} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-sm text-ink-2 hover:bg-surface-muted">
            <Languages className="size-4" />{t('common.language')}
          </button>
          <NavLink to="/me" className="flex items-center gap-2 h-9 px-2 rounded-lg hover:bg-surface-muted">
            <UserCircle2 className="size-6 text-ink-3" />
            <span className="hidden sm:block text-sm text-ink max-w-[160px] truncate">{profile?.full_name || profile?.username}</span>
          </NavLink>
          <button onClick={() => void signOut()} className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-ink-2 hover:bg-surface-muted" title={t('auth.signOut')}>
            <LogOut className="size-4 rtl:rotate-180" />
          </button>
        </header>
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
