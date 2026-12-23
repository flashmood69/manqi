// The UI languages ManQI ships (DECISIONS B-114). English is the primary language: the reference
// of every translation and the fallback. A new language needs its dictionary next to en.json,
// an entry here, a loader in src/web/lib/language.ts and a migration of `users_locale_check`.

/** In the order the pickers show them: by their own names. */
export const LOCALES = ['de', 'en', 'es', 'fr', 'it', 'pt'] as const;
export type Locale = (typeof LOCALES)[number];

/** Each language in its own words, so people find theirs; never translated. */
export const LOCALE_NAMES: Record<Locale, string> = {
  de: 'Deutsch',
  en: 'English',
  es: 'Español',
  fr: 'Français',
  it: 'Italiano',
  pt: 'Português (Brasil)',
};

export function isLocale(value: unknown): value is Locale {
  return (LOCALES as readonly unknown[]).includes(value);
}

/**
 * The first of the preferred language tags (e.g. `navigator.languages`) that ManQI has, by its
 * language part (`it-CH` is Italian); English when it has none of them.
 */
export function matchLocale(preferred: readonly string[]): Locale {
  for (const tag of preferred) {
    const language = tag.split('-')[0]?.toLowerCase();
    if (isLocale(language)) return language;
  }
  return 'en';
}
