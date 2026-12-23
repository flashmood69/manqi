// UI text (DECISIONS A-18): every string shown to users goes through t('key').
// en.json, the reference, holds flat dotted keys; a typo in a key fails `tsc`. Every other
// language is a file with the same keys (B-114; i18n.test.ts compares them).
//
// Message syntax: `{name}` placeholders, filled from params (numbers formatted with Intl for
// the locale). A plural message is an object of Intl.PluralRules categories, chosen by
// `params.count`: { "one": "{count} work order", "other": "{count} work orders" }.

import en from './en.json' with { type: 'json' };
import type { Locale } from './locales.ts';

export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
export type Message = string | ({ other: string } & Partial<Record<PluralCategory, string>>);
export type Messages = Record<string, Message>;
export type Params = Record<string, string | number>;

export type MessageKey = keyof typeof en;

export function createTranslator<M extends Messages>(
  messages: M,
  locale: string,
): (key: keyof M & string, params?: Params) => string {
  const plurals = new Intl.PluralRules(locale);
  const numbers = new Intl.NumberFormat(locale);

  return (key, params = {}) => {
    const message: Message | undefined = messages[key];
    if (message === undefined) return key;

    const count = params.count;
    const text =
      typeof message === 'string'
        ? message
        : typeof count === 'number'
          ? (message[plurals.select(count)] ?? message.other)
          : message.other;

    return text.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
      const value = params[name];
      if (value === undefined) return placeholder;
      return typeof value === 'number' ? numbers.format(value) : value;
    });
  };
}

type Translator = (key: MessageKey, params?: Params) => string;

const english: Translator = createTranslator(en, 'en');
let translator = english;
let locale: Locale = 'en';

/** UI text in the current language. */
export const t: Translator = (key, params) => translator(key, params);

/** The language of `t`, for dates and numbers next to it. */
export function currentLocale(): Locale {
  return locale;
}

/**
 * Switches `t`. Only for the browser, which shows one user's language at a time
 * (src/web/lib/language.ts); on the server `t` stays English, because requests of users with
 * different languages overlap (B-114 point 5).
 */
export function setLanguage(next: Locale, messages: Messages = en): void {
  translator = next === 'en' ? english : createTranslator(messages, next);
  locale = next;
}
