// The browser's UI language (DECISIONS B-114). In order: the signed-in user's own choice, the
// choice made on this device's signed-out pages, the browser's languages, English.
//
// Both choices are kept in localStorage: the user's, so the app opens in it (also offline)
// before the server says who is signed in; the device's, for the pages without a user. The
// dictionary is loaded before anything is shown. A choice made while a page is open reloads it,
// so no text of the old language stays behind.

import { currentLocale, type Messages, setLanguage } from '../../shared/i18n/index.ts';
import { isLocale, type Locale, matchLocale } from '../../shared/i18n/locales.ts';

const USER_KEY = 'manqi.user_locale';
const DEVICE_KEY = 'manqi.locale';

/** English is part of the app; every other language is a file of its own, loaded when used. */
const DICTIONARIES: Record<Exclude<Locale, 'en'>, () => Promise<{ default: Messages }>> = {
  de: () => import('../../shared/i18n/de.json', { with: { type: 'json' } }),
  es: () => import('../../shared/i18n/es.json', { with: { type: 'json' } }),
  fr: () => import('../../shared/i18n/fr.json', { with: { type: 'json' } }),
  it: () => import('../../shared/i18n/it.json', { with: { type: 'json' } }),
  pt: () => import('../../shared/i18n/pt.json', { with: { type: 'json' } }),
};

function read(key: string): Locale | null {
  try {
    const value = localStorage.getItem(key);
    return isLocale(value) ? value : null;
  } catch {
    return null;
  }
}

function write(key: string, locale: Locale | null): void {
  try {
    if (locale === null) localStorage.removeItem(key);
    else localStorage.setItem(key, locale);
  } catch {
    // Storage blocked: the user's choice still arrives with the session.
  }
}

/** The language of someone without a choice of their own. */
function deviceLocale(): Locale {
  return read(DEVICE_KEY) ?? matchLocale(navigator.languages);
}

async function show(locale: Locale): Promise<void> {
  if (locale !== currentLocale()) {
    try {
      if (locale === 'en') setLanguage('en');
      else setLanguage(locale, (await DICTIONARIES[locale]()).default);
    } catch {
      // The file could not be loaded: a readable page in the current language beats none.
    }
  }
  document.documentElement.lang = currentLocale();
}

/** Before the first render. */
export function startLanguage(): Promise<void> {
  return show(read(USER_KEY) ?? deviceLocale());
}

/** The server said who is signed in: their language, before their pages are shown. */
export function applyAccountLanguage(locale: Locale | null): Promise<void> {
  write(USER_KEY, locale);
  return show(locale ?? deviceLocale());
}

/** Nobody is signed in: the next start uses the device's language again. */
export function forgetAccountLanguage(): void {
  write(USER_KEY, null);
}

/** Signed-out pages: remembers the choice on this device and shows the page in it. */
export function chooseDeviceLanguage(locale: Locale): void {
  write(DEVICE_KEY, locale);
  window.location.reload();
}

/** After the account's language was saved on the server. */
export function reloadInAccountLanguage(locale: Locale | null): void {
  write(USER_KEY, locale);
  window.location.reload();
}
