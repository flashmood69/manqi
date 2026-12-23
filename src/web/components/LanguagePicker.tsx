// Choosing the UI language (PRD NFR-17, DECISIONS B-114 point 3): in the account area for the
// signed-in user, and on the signed-out pages for this device. Languages are named in their own
// words. A choice reloads the page in the new language.

import { useMutation } from '@tanstack/react-query';
import { Languages } from 'lucide-react';
import { useId } from 'react';
import { currentLocale, t } from '../../shared/i18n/index.ts';
import { isLocale, LOCALE_NAMES, LOCALES, type Locale } from '../../shared/i18n/locales.ts';
import type { SessionResponse } from '../../shared/schemas/auth.ts';
import { ApiError, api } from '../lib/api.ts';
import { chooseDeviceLanguage, reloadInAccountLanguage } from '../lib/language.ts';
import { useSession } from '../session.tsx';

const SELECT =
  'rounded-md border border-input bg-background px-2 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm';

function LocaleOptions() {
  return LOCALES.map((locale) => (
    <option key={locale} value={locale} lang={locale}>
      {LOCALE_NAMES[locale]}
    </option>
  ));
}

/** The signed-in user's own language, saved with the account. */
export function AccountLanguage() {
  const { user, offline } = useSession();
  const id = useId();
  const save = useMutation({
    mutationFn: (locale: Locale | null) =>
      api<SessionResponse>('/auth/locale', { method: 'PUT', body: { locale } }),
    onSuccess: ({ user: saved }) => reloadInAccountLanguage(saved.locale ?? null),
  });
  return (
    <div className="px-3 text-sm">
      <div className="flex min-h-11 items-center gap-3">
        <Languages className="size-5 shrink-0" aria-hidden />
        <label htmlFor={id}>{t('language.label')}</label>
      </div>
      {/* On its own line: the sidebar is too narrow for the longest option next to the label. */}
      <select
        id={id}
        className={`${SELECT} h-11 w-full`}
        value={user.locale ?? ''}
        disabled={offline || save.isPending}
        onChange={(e) => save.mutate(isLocale(e.target.value) ? e.target.value : null)}
      >
        <option value="">{t('language.browser')}</option>
        <LocaleOptions />
      </select>
      {save.isError && (
        <p role="alert" className="text-destructive">
          {save.error instanceof ApiError && save.error.code === 'NETWORK'
            ? t('common.error.network')
            : t('common.error.generic')}
        </p>
      )}
    </div>
  );
}

/** The language of the signed-out pages, remembered on this device. */
export function DeviceLanguage() {
  return (
    <select
      aria-label={t('language.label')}
      className={`${SELECT} h-11`}
      value={currentLocale()}
      onChange={(e) => {
        if (isLocale(e.target.value)) chooseDeviceLanguage(e.target.value);
      }}
    >
      <LocaleOptions />
    </select>
  );
}
