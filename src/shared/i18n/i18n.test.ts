import { afterEach, describe, expect, test } from 'vitest';
import german from './de.json' with { type: 'json' };
import en from './en.json' with { type: 'json' };
import spanish from './es.json' with { type: 'json' };
import french from './fr.json' with { type: 'json' };
import {
  createTranslator,
  currentLocale,
  type Message,
  type Messages,
  setLanguage,
  t,
} from './index.ts';
import italian from './it.json' with { type: 'json' };
import { LOCALES, type Locale, matchLocale } from './locales.ts';
import portuguese from './pt.json' with { type: 'json' };

const messages = {
  'wo.title': 'Work order {number}',
  'wo.assigned': '{name} assigned {number} to {assignee}',
  'wo.count': { one: '{count} work order', other: '{count} work orders' },
  'wo.only_other': { other: '{count} items' },
  'plain.text': 'No placeholders',
};

describe('createTranslator', () => {
  const tr = createTranslator(messages, 'en');

  test('returns the message for a key', () => {
    expect(tr('plain.text')).toBe('No placeholders');
  });

  test('fills placeholders, formatting numbers for the locale', () => {
    expect(tr('wo.title', { number: 'WO-000123' })).toBe('Work order WO-000123');
    expect(tr('wo.assigned', { name: 'Ann', number: 'WO-1', assignee: 'Bo' })).toBe(
      'Ann assigned WO-1 to Bo',
    );
    expect(tr('wo.title', { number: 1234.5 })).toBe('Work order 1,234.5');
  });

  test('leaves unknown placeholders visible', () => {
    expect(tr('wo.title')).toBe('Work order {number}');
  });

  test('chooses the plural form with Intl.PluralRules', () => {
    expect(tr('wo.count', { count: 1 })).toBe('1 work order');
    expect(tr('wo.count', { count: 0 })).toBe('0 work orders');
    expect(tr('wo.count', { count: 2500 })).toBe('2,500 work orders');
  });

  test('falls back to "other" when the plural category is missing', () => {
    expect(tr('wo.only_other', { count: 1 })).toBe('1 items');
    expect(tr('wo.count')).toBe('{count} work orders');
  });

  test('uses the locale for plurals and numbers', () => {
    const it = createTranslator({ n: { one: '{count} ordine', other: '{count} ordini' } }, 'it-IT');
    expect(it('n', { count: 1 })).toBe('1 ordine');
    expect(it('n', { count: 1500 })).toBe('1500 ordini');
    expect(it('n', { count: 12345.5 })).toBe('12.345,5 ordini');
  });

  test('an unknown key at runtime is returned as is', () => {
    expect(tr('does.not.exist' as 'plain.text')).toBe('does.not.exist');
  });
});

describe('t (English)', () => {
  test('uses en.json', () => {
    expect(t('app.name')).toBe('ManQI');
  });

  test('en.json has flat dotted keys and valid messages', () => {
    for (const [key, value] of Object.entries(en as Record<string, unknown>)) {
      expect(key).toMatch(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/);
      if (typeof value === 'string') continue;
      expect(value, key).toHaveProperty('other');
      for (const [category, text] of Object.entries(value as Record<string, unknown>)) {
        expect(['zero', 'one', 'two', 'few', 'many', 'other']).toContain(category);
        expect(typeof text).toBe('string');
      }
    }
  });
});

describe('setLanguage', () => {
  afterEach(() => setLanguage('en'));

  test('switches t and its locale, and back to English', () => {
    expect(currentLocale()).toBe('en');
    setLanguage('it', italian);
    expect(currentLocale()).toBe('it');
    expect(t('common.save')).toBe('Salva');
    setLanguage('en');
    expect(t('common.save')).toBe('Save');
  });
});

// B-114 point 2: a language ships complete, with the same placeholders as English and every
// plural form its rules need.
const DICTIONARIES: Record<Exclude<Locale, 'en'>, Messages> = {
  de: german,
  es: spanish,
  fr: french,
  it: italian,
  pt: portuguese,
};

test('every language but English has a dictionary', () => {
  expect(Object.keys(DICTIONARIES)).toEqual(LOCALES.filter((locale) => locale !== 'en'));
});

describe.each(Object.entries(DICTIONARIES))('%s.json', (locale, dictionary) => {
  const reference: Messages = en;
  const forms = (message: Message | undefined) =>
    typeof message === 'object' ? Object.values(message) : [message ?? ''];
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

  test('has exactly the keys of en.json, none empty', () => {
    expect(Object.keys(dictionary).sort()).toEqual(Object.keys(reference).sort());
    for (const [key, message] of Object.entries(dictionary)) {
      for (const text of forms(message)) expect(text.trim(), key).not.toBe('');
    }
  });

  test('has the placeholders of English', () => {
    for (const [key, message] of Object.entries(reference)) {
      const expected = new Set(forms(message).flatMap(placeholders));
      const actual = new Set(forms(dictionary[key]).flatMap(placeholders));
      expect(actual, key).toEqual(expected);
    }
  });

  test('has the plural forms of the language', () => {
    const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
    for (const [key, message] of Object.entries(reference)) {
      if (typeof message === 'string') expect(typeof dictionary[key], key).toBe('string');
      else expect(Object.keys(dictionary[key] ?? {}).sort(), key).toEqual([...categories].sort());
    }
  });
});

test('matchLocale takes the first language ManQI has, else English', () => {
  expect(matchLocale(['it-CH', 'en'])).toBe('it');
  expect(matchLocale(['nl-NL', 'EN-us', 'it'])).toBe('en');
  expect(matchLocale(['pt-PT'])).toBe('pt');
  expect(matchLocale(['nl', 'pl'])).toBe('en');
  expect(matchLocale([])).toBe('en');
});
