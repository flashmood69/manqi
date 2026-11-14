// UI text (DECISIONS A-18): every string shown to users goes through t('key').
// en.json holds flat dotted keys; a typo in a key fails `tsc`. Other languages come later.
//
// Message syntax: `{name}` placeholders, filled from params (numbers formatted with Intl for
// the locale). A plural message is an object of Intl.PluralRules categories, chosen by
// `params.count`: { "one": "{count} work order", "other": "{count} work orders" }.

import en from './en.json' with { type: 'json' };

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

/** English UI text. */
export const t: (key: MessageKey, params?: Params) => string = createTranslator(en, 'en');
