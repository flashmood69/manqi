// App shell: sidebar on desktop (≥ 768 px), bottom bar on phones (PRD MOB-05: large targets,
// one-handed use). "More" opens the full section list in a dialog. The notification bell sits
// next to the logo on both (B-67), with the sync indicator for those who work offline (B-85).

import { KeyRound, LogOut, Menu, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router';
import { t } from '../../shared/i18n/index.ts';
import logoUrl from '../assets/brand/manqi.svg';
import { NotificationBell } from '../features/notifications/common.tsx';
import { SyncIndicator } from '../features/sync/SyncIndicator.tsx';
import { InstallApp } from '../install/InstallApp.tsx';
import { cn } from '../lib/utils.ts';
import {
  PHONE_BAR_SECTIONS,
  type Section,
  SIDEBAR_SECTIONS,
  visibleSections,
} from '../navigation.ts';
import { useSession } from '../session.tsx';
import { AccountLanguage } from './LanguagePicker.tsx';

function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('flex items-center gap-2 font-semibold', className)}>
      {/* The logo is black line art: invert it on dark backgrounds. */}
      <img src={logoUrl} alt="" className="size-8 dark:invert" />
      {t('app.name')}
    </span>
  );
}

function SidebarLink({ section, onNavigate }: { section: Section; onNavigate?: () => void }) {
  const Icon = section.icon;
  return (
    <NavLink
      to={section.path}
      end={section.path === '/'}
      onClick={onNavigate}
      className={({ isActive }) =>
        cn(
          'flex min-h-11 items-center gap-3 rounded-md px-3 text-sm hover:bg-sidebar-accent',
          isActive && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground',
        )
      }
    >
      <Icon className="size-5" aria-hidden />
      {t(section.label)}
    </NavLink>
  );
}

/** Who is signed in, and the way out. In the sidebar (desktop) and the "More" sheet (phone). */
function Account() {
  const { user, signOut } = useSession();
  return (
    <div className="grid grid-cols-1 gap-2 border-t border-sidebar-border pt-3">
      <p className="px-3 text-sm">
        <span className="sr-only">{t('session.signed_in_as', { name: user.name })}</span>
        <span aria-hidden className="block truncate font-medium">
          {user.name}
        </span>
        <span className="block truncate text-muted-foreground">{user.email}</span>
      </p>
      <Link
        to="/change-password"
        className="flex min-h-11 items-center gap-3 rounded-md px-3 text-sm hover:bg-sidebar-accent"
      >
        <KeyRound className="size-5" aria-hidden />
        {t('session.change_password')}
      </Link>
      <AccountLanguage />
      <InstallApp />
      <button
        type="button"
        onClick={() => void signOut()}
        className="flex min-h-11 items-center gap-3 rounded-md px-3 text-sm hover:bg-sidebar-accent"
      >
        <LogOut className="size-5" aria-hidden />
        {t('session.sign_out')}
      </button>
    </div>
  );
}

const barItemClass =
  'flex min-h-16 flex-col items-center justify-center gap-1 text-center text-xs text-muted-foreground';

function MoreDialog() {
  const [open, setOpen] = useState(false);
  const { user } = useSession();
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className={barItemClass}>
        <Menu className="size-6" aria-hidden />
        {t('nav.more')}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content
          className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-xl border-t bg-background p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
          aria-describedby={undefined}
        >
          <div className="mb-2 flex items-center justify-between">
            <Dialog.Title className="font-semibold">{t('nav.all_sections')}</Dialog.Title>
            <Dialog.Close
              className="flex size-11 items-center justify-center rounded-md hover:bg-accent"
              aria-label={t('nav.close')}
            >
              <X className="size-5" aria-hidden />
            </Dialog.Close>
          </div>
          <ul className="grid gap-1">
            {visibleSections(SIDEBAR_SECTIONS, user).map((section) => (
              <li key={section.path}>
                <SidebarLink section={section} onNavigate={() => setOpen(false)} />
              </li>
            ))}
          </ul>
          <div className="mt-3">
            <Account />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function AppShell() {
  const { user } = useSession();
  return (
    <div className="min-h-dvh md:flex">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-md focus:bg-background focus:p-2"
      >
        {t('app.skip_to_content')}
      </a>

      <aside className="hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex md:w-64 md:shrink-0 md:flex-col">
        <div className="flex h-16 items-center justify-between pr-3 pl-6">
          <Logo />
          <div className="flex items-center">
            <SyncIndicator />
            <NotificationBell />
          </div>
        </div>
        <nav aria-label={t('nav.main')} className="px-3">
          <ul className="grid gap-1">
            {visibleSections(SIDEBAR_SECTIONS, user).map((section) => (
              <li key={section.path}>
                <SidebarLink section={section} />
              </li>
            ))}
          </ul>
        </nav>
        <div className="mt-auto p-3">
          <Account />
        </div>
      </aside>

      <header className="flex h-14 items-center justify-between border-b pr-2 pl-4 md:hidden">
        <Logo />
        <div className="flex items-center">
          <SyncIndicator />
          <NotificationBell />
        </div>
      </header>

      <main
        id="main"
        className="min-w-0 flex-1 pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0"
      >
        <Outlet />
      </main>

      <nav
        aria-label={t('nav.phone')}
        className="fixed inset-x-0 bottom-0 grid grid-cols-5 border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {visibleSections(PHONE_BAR_SECTIONS, user).map((section) => {
          const Icon = section.icon;
          return (
            <NavLink
              key={section.path}
              to={section.path}
              className={({ isActive }) =>
                cn(barItemClass, isActive && 'font-medium text-foreground')
              }
            >
              <Icon className="size-6" aria-hidden />
              {t(section.label)}
            </NavLink>
          );
        })}
        <MoreDialog />
      </nav>
    </div>
  );
}
