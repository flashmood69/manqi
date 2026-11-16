// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PushSettings } from '../../../shared/schemas/push.ts';
import { resetServiceWorker } from '../../push/client.ts';
import { fakeBrowser, removeFakeBrowser } from '../../push/fake-browser.ts';
import { apiError, fakeServer, json, renderApp } from '../../testing.tsx';

const KEY = 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA';

beforeEach(() => {
  resetServiceWorker();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  removeFakeBrowser();
});

/** The notifications list (empty) and /push with `settings`, changed by PUT /push/mutes. */
function pushServer(settings: PushSettings, options: { mutesFail?: boolean } = {}) {
  return fakeServer('technician', ({ url, method, body }) => {
    if (url.startsWith('/api/v1/notifications?')) return json({ items: [], total: 0, unread: 0 });
    if (url === '/api/v1/push' && method === 'GET') return json(settings);
    if (url === '/api/v1/push/mutes' && method === 'PUT') {
      if (options.mutesFail) return apiError(500, 'INTERNAL_ERROR');
      settings.muted_kinds = (body as { muted_kinds: PushSettings['muted_kinds'] }).muted_kinds;
      return json(settings);
    }
    if (url === '/api/v1/push/subscription' || url === '/api/v1/push/unsubscribe') {
      return new Response(null, { status: 204 });
    }
    return undefined;
  });
}

const ON: PushSettings = { enabled: true, public_key: KEY, muted_kinds: [] };

describe('push on this device', () => {
  test('a server without push says so and offers nothing', async () => {
    pushServer({ ...ON, enabled: false });
    renderApp('/notifications');
    expect(await screen.findByText(/not set up on this server/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn on push' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Push me about' })).toBeNull();
  });

  test('a browser without push explains it, with the iPhone note; mutes still work', async () => {
    const requests = pushServer({ ...ON });
    renderApp('/notifications');
    expect(await screen.findByText(/This browser cannot receive push/)).toBeTruthy();
    expect(screen.getByText(/add ManQI to the home screen/)).toBeTruthy();

    const lowStock = screen.getByRole('checkbox', { name: 'Low stock' }) as HTMLInputElement;
    expect(lowStock.checked).toBe(true);
    fireEvent.click(lowStock);
    await waitFor(() =>
      expect(
        (screen.getByRole('checkbox', { name: 'Low stock' }) as HTMLInputElement).checked,
      ).toBe(false),
    );
    expect(requests).toContainEqual({
      method: 'PUT',
      url: '/api/v1/push/mutes',
      body: { muted_kinds: ['low_stock'] },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Low stock' }));
    await waitFor(() => expect(requests.at(-1)?.body).toEqual({ muted_kinds: [] }));
  });

  test('a failing mute change shows an error', async () => {
    pushServer({ ...ON }, { mutesFail: true });
    renderApp('/notifications');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Alerts' }));
    expect(await screen.findByText('Saving failed. Try again.')).toBeTruthy();
  });

  test('blocked notifications point to the browser settings', async () => {
    fakeBrowser({ permission: 'denied' });
    pushServer({ ...ON });
    renderApp('/notifications');
    expect(await screen.findByText(/blocked for ManQI/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn on push' })).toBeNull();
  });

  test('turn on, then off', async () => {
    const browser = fakeBrowser();
    const requests = pushServer({ ...ON });
    renderApp('/notifications');
    expect(await screen.findByText('Push is off on this device.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on push' }));
    expect(await screen.findByText('Push is on for this device.')).toBeTruthy();
    expect(browser.pushManager.subscribe).toHaveBeenCalled();
    expect(requests.some((r) => r.url === '/api/v1/push/subscription')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Turn off push' }));
    expect(await screen.findByText('Push is off on this device.')).toBeTruthy();
    expect(requests.some((r) => r.url === '/api/v1/push/unsubscribe')).toBe(true);
  });

  test('refusing permission when asked shows blocked; a broken key shows an error', async () => {
    fakeBrowser({ answer: 'denied' });
    pushServer({ ...ON });
    renderApp('/notifications');
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on push' }));
    expect(await screen.findByText(/blocked for ManQI/)).toBeTruthy();
    cleanup();
    removeFakeBrowser();
    resetServiceWorker();

    fakeBrowser();
    pushServer({ ...ON, public_key: '%%%' });
    renderApp('/notifications');
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on push' }));
    expect(await screen.findByText('Push could not be changed. Try again.')).toBeTruthy();
  });

  test('a subscribed browser shows push on; a broken service worker shows an error', async () => {
    fakeBrowser({ permission: 'granted', subscribed: true });
    pushServer({ ...ON });
    renderApp('/notifications');
    expect(await screen.findByText('Push is on for this device.')).toBeTruthy();
    cleanup();
    removeFakeBrowser();
    resetServiceWorker();

    const browser = fakeBrowser();
    browser.serviceWorker.register.mockRejectedValueOnce(new Error('no worker'));
    pushServer({ ...ON });
    renderApp('/notifications');
    expect(await screen.findByText(/could not be checked/)).toBeTruthy();
  });

  test('settings that cannot be loaded show an error', async () => {
    fakeServer('technician', ({ url }) =>
      url.startsWith('/api/v1/notifications?')
        ? json({ items: [], total: 0, unread: 0 })
        : apiError(500, 'INTERNAL_ERROR'),
    );
    renderApp('/notifications');
    expect(await screen.findByText('The data could not be loaded. Try again.')).toBeTruthy();
  });
});
