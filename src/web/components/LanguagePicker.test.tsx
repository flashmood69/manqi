// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '../../shared/i18n/index.ts';
import * as language from '../lib/language.ts';
import { apiError, fakeServer, json, renderApp } from '../testing.tsx';

const USER = {
  id: '019a8c7e-0000-7000-8000-0000000000e1',
  email: 'user@example.test',
  name: 'Test user',
  role: 'requester',
  site_ids: [],
  is_password_temporary: false,
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  setLanguage('en');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function accountPicker() {
  const sidebar = await screen.findByRole('complementary');
  return within(sidebar).getByRole<HTMLSelectElement>('combobox');
}

test('a signed-in user sees their language and saves another one', async () => {
  const reload = vi.spyOn(language, 'reloadInAccountLanguage').mockReturnValue();
  const requests = fakeServer(
    'requester',
    (req) =>
      req.url === '/api/v1/auth/locale' ? json({ user: { ...USER, locale: 'en' } }) : undefined,
    { me: () => json({ user: { ...USER, locale: 'it' } }) },
  );
  renderApp('/not-a-page');
  const picker = await accountPicker();
  expect(screen.getByRole('heading', { name: 'Pagina non trovata' })).toBeTruthy();
  expect(picker.value).toBe('it');
  fireEvent.change(picker, { target: { value: 'en' } });
  await waitFor(() => expect(reload).toHaveBeenCalledWith('en'));
  expect(requests).toContainEqual({
    method: 'PUT',
    url: '/api/v1/auth/locale',
    body: { locale: 'en' },
  });
});

test('a failed save is shown and nothing is reloaded', async () => {
  const reload = vi.spyOn(language, 'reloadInAccountLanguage').mockReturnValue();
  fakeServer('requester', () => apiError(500, 'INTERNAL_ERROR'));
  renderApp('/not-a-page');
  fireEvent.change(await accountPicker(), { target: { value: 'it' } });
  expect((await screen.findByRole('alert')).textContent).toBe('Saving failed. Try again.');
  expect(reload).not.toHaveBeenCalled();
});

test('the sign-in page offers the languages for this device', async () => {
  const choose = vi.spyOn(language, 'chooseDeviceLanguage').mockReturnValue();
  fakeServer('requester', () => undefined, { me: () => apiError(401, 'UNAUTHENTICATED') });
  renderApp('/login');
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Language' });
  expect([...picker.options].map((o) => o.text)).toEqual([
    'Deutsch',
    'English',
    'Español',
    'Français',
    'Italiano',
    'Português (Brasil)',
  ]);
  fireEvent.change(picker, { target: { value: 'it' } });
  expect(choose).toHaveBeenCalledWith('it');
});
