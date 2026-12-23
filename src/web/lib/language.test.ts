// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { currentLocale, setLanguage, t } from '../../shared/i18n/index.ts';
import type { Locale } from '../../shared/i18n/locales.ts';
import { formatDay, formatNumber, parseDecimal } from './format.ts';
import { applyAccountLanguage, forgetAccountLanguage, startLanguage } from './language.ts';

function browserLanguages(...languages: string[]) {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
}

beforeEach(() => {
  localStorage.clear();
  browserLanguages('en-US');
});
afterEach(() => {
  setLanguage('en');
  vi.restoreAllMocks();
});

describe('startLanguage', () => {
  test('uses the browser language, and sets the page language', async () => {
    browserLanguages('it-IT', 'en');
    await startLanguage();
    expect(t('common.save')).toBe('Salva');
    expect(document.documentElement.lang).toBe('it');
  });

  test('the device choice wins over the browser, the last user over both', async () => {
    browserLanguages('it-IT');
    localStorage.setItem('manqi.locale', 'en');
    await startLanguage();
    expect(currentLocale()).toBe('en');
    localStorage.setItem('manqi.user_locale', 'it');
    await startLanguage();
    expect(currentLocale()).toBe('it');
  });

  test('ignores a stored language ManQI does not have, and blocked storage', async () => {
    localStorage.setItem('manqi.locale', 'xx');
    await startLanguage();
    expect(currentLocale()).toBe('en');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    browserLanguages('it');
    await startLanguage();
    expect(currentLocale()).toBe('it');
  });
});

test('the account language is remembered for the next (offline) start, then forgotten', async () => {
  await applyAccountLanguage('it');
  expect(currentLocale()).toBe('it');
  setLanguage('en');
  await startLanguage();
  expect(currentLocale()).toBe('it');

  forgetAccountLanguage();
  await startLanguage();
  expect(currentLocale()).toBe('en');
});

test('a user without a choice gets the device language, not the previous user’s', async () => {
  await applyAccountLanguage('it');
  await applyAccountLanguage(null);
  expect(currentLocale()).toBe('en');
  expect(document.documentElement.lang).toBe('en');
});

test('dates and numbers follow the language', async () => {
  expect(parseDecimal('8.5')).toBe(8.5);
  expect(parseDecimal('8,5')).toBeNaN();
  await applyAccountLanguage('it');
  expect(formatDay('2024-02-29')).toBe('29 feb 2024');
  expect(formatNumber(12345.5)).toBe('12.345,5');
  expect(parseDecimal('8,5')).toBe(8.5);
  expect(parseDecimal('8.5')).toBe(8.5);
});

test('every language loads its own dictionary', async () => {
  const save = { de: 'Speichern', en: 'Save', es: 'Guardar', fr: 'Enregistrer', it: 'Salva' };
  for (const [locale, text] of Object.entries({ ...save, pt: 'Salvar' })) {
    await applyAccountLanguage(locale as Locale);
    expect(t('common.save')).toBe(text);
    expect(document.documentElement.lang).toBe(locale);
  }
});
