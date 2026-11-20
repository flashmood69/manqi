// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ApiKey } from '../../shared/schemas/api-keys.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SITE_A = {
  id: '019a8c7e-0000-7000-8000-00000000000a',
  code: 'ALPHA',
  name: 'Alpha',
  archived_at: null,
};
const SITE_OLD = {
  id: '019a8c7e-0000-7000-8000-00000000000c',
  code: 'OLD',
  name: 'Old',
  archived_at: 'x',
};
const SECRET = `mq_ab12cd34_${'k'.repeat(43)}`;

function apiKey(overrides: Partial<ApiKey> = {}): ApiKey {
  return {
    id: crypto.randomUUID(),
    name: 'Line 1 gateway',
    prefix: 'ab12cd34',
    site_ids: [SITE_A.id],
    created_by: crypto.randomUUID(),
    created_by_name: 'Ada Admin',
    created_at: '2026-11-15T09:00:00.000Z',
    last_used_at: null,
    revoked_at: null,
    ...overrides,
  };
}

function keysServer(initial: ApiKey[], onWrite?: (req: FakeRequest) => Response | undefined) {
  let keys = [...initial];
  return fakeServer('admin', (req) => {
    if (req.url.startsWith('/api/v1/sites?')) return json({ items: [SITE_A, SITE_OLD], total: 2 });
    if (req.method === 'GET' && req.url.startsWith('/api/v1/api-keys?')) {
      const all = req.url.includes('include_revoked=true');
      const items = keys.filter((k) => all || !k.revoked_at);
      return json({ items, total: items.length });
    }
    const custom = onWrite?.(req);
    if (custom) return custom;
    if (req.method === 'POST' && req.url === '/api/v1/api-keys') {
      const body = req.body as { name: string; site_ids: string[] };
      const created = apiKey({ name: body.name, site_ids: body.site_ids });
      keys = [...keys, created];
      return json({ api_key: created, secret: SECRET }, 201);
    }
    const revoke = req.url.match(/^\/api\/v1\/api-keys\/(.+)\/revoke$/);
    if (req.method === 'POST' && revoke) {
      keys = keys.map((k) =>
        k.id === revoke[1] ? { ...k, revoked_at: '2026-11-15T10:00:00.000Z' } : k,
      );
      return json(keys.find((k) => k.id === revoke[1]));
    }
    return undefined;
  });
}

describe('Admin › API keys', () => {
  test('lists keys by prefix only, with sites, creator and last use', async () => {
    keysServer([
      apiKey(),
      apiKey({ name: 'Used gateway', last_used_at: '2026-11-15T09:30:00.000Z' }),
    ]);
    renderApp('/admin/api-keys');
    const row = (await screen.findByText('Line 1 gateway')).closest('tr') as HTMLElement;
    expect(within(row).getByText('mq_ab12cd34_…')).toBeTruthy();
    expect(within(row).getByText('ALPHA')).toBeTruthy();
    expect(within(row).getByText('by Ada Admin')).toBeTruthy();
    expect(within(row).getByText('Never')).toBeTruthy();
    const used = screen.getByText('Used gateway').closest('tr') as HTMLElement;
    expect(used.querySelectorAll('time')[1]?.getAttribute('dateTime')).toBe(
      '2026-11-15T09:30:00.000Z',
    );
  });

  test('creates a key for active sites and shows it once, with copy and MQTT hint', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const requests = keysServer([]);
    renderApp('/admin/api-keys');
    fireEvent.click(await screen.findByRole('button', { name: 'Create key' }));
    const dialog = screen.getByRole('dialog', { name: 'New API key' });
    // Archived sites are not offered.
    expect(within(dialog).queryByLabelText('OLD · Old')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Press gateway' } });
    fireEvent.click(within(dialog).getByLabelText('ALPHA · Alpha'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create key' }));

    const secretDialog = await screen.findByRole('dialog', { name: 'Key for Press gateway' });
    expect(within(secretDialog).getByText(SECRET)).toBeTruthy();
    expect(within(secretDialog).getByText(/You will not see it again/)).toBeTruthy();
    expect(
      within(secretDialog).getByText('For MQTT: user name ab12cd34, password = the whole key.'),
    ).toBeTruthy();
    fireEvent.click(within(secretDialog).getByRole('button', { name: 'Copy key' }));
    expect(writeText).toHaveBeenCalledWith(SECRET);
    expect(await within(secretDialog).findByRole('button', { name: 'Copied' })).toBeTruthy();

    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({
      op_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: 'Press gateway',
      site_ids: [SITE_A.id],
    });

    // Once closed, the secret is gone from the page.
    fireEvent.click(within(secretDialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(await screen.findByText('Press gateway')).toBeTruthy();
  });

  test('a retried create explains why the key cannot be shown', async () => {
    keysServer([], (req) =>
      req.method === 'POST' && req.url === '/api/v1/api-keys'
        ? json({ api_key: apiKey({ name: 'Again' }), secret: null }, 201)
        : undefined,
    );
    renderApp('/admin/api-keys');
    fireEvent.click(await screen.findByRole('button', { name: 'Create key' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Again' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText(/already created by an earlier attempt/)).toBeTruthy();
  });

  test('validation errors from the server are shown', async () => {
    keysServer([], (req) =>
      req.method === 'POST' ? apiError(400, 'VALIDATION_FAILED') : undefined,
    );
    renderApp('/admin/api-keys');
    fireEvent.click(await screen.findByRole('button', { name: 'Create key' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create key' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('not valid');
  });

  test('revoking asks first; revoked keys show on request without a revoke button', async () => {
    const requests = keysServer([apiKey()]);
    renderApp('/admin/api-keys');
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Line 1 gateway' }));
    const confirm = screen.getByRole('dialog', { name: 'Revoke Line 1 gateway?' });
    expect(within(confirm).getByText(/cannot be undone/)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(requests.some((r) => r.url.endsWith('/revoke'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Revoke Line 1 gateway' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByText('No API keys yet.')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Show revoked'));
    const row = (await screen.findByText('Line 1 gateway')).closest('tr') as HTMLElement;
    expect(within(row).getByText('Revoked')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: /^Revoke/ })).toBeNull();
    // A revoked key keeps its ingest report (B-90).
    expect(within(row).getByRole('button', { name: /^Ingest report/ })).toBeTruthy();
  });

  test('a failed revoke keeps the dialog with an error', async () => {
    keysServer([apiKey()], (req) =>
      req.url.endsWith('/revoke') ? apiError(500, 'INTERNAL_ERROR') : undefined,
    );
    renderApp('/admin/api-keys');
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Line 1 gateway' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    expect((await within(screen.getByRole('dialog')).findByRole('alert')).textContent).toBe(
      'Saving failed. Try again.',
    );
  });

  test('managers are told the page is not for them', async () => {
    const requests = fakeServer('manager');
    renderApp('/admin/api-keys');
    expect(await screen.findByText('You do not have access to this page.')).toBeTruthy();
    expect(requests.some((r) => r.url.startsWith('/api/v1/api-keys'))).toBe(false);
  });
});

describe('API keys › ingest report (B-90)', () => {
  test('shows the counts and the last problems of a key, newest first', async () => {
    const key = apiKey();
    keysServer([key], (req) =>
      req.url === `/api/v1/api-keys/${key.id}/ingest-report`
        ? json({
            since: '2026-11-20T09:00:00.000Z',
            accepted: 1200,
            duplicates: 3,
            rejected: { SENSOR_UNKNOWN: 2 },
            rate_limited: 0,
            recent: [
              {
                occurred_at: '2026-11-20T10:00:00.000Z',
                channel: 'rest',
                code: 'SENSOR_UNKNOWN',
                asset: 'PUMP-03',
                sensor: 'presure',
                at: '2026-11-20T10:00:00.000Z',
                topic: null,
              },
            ],
          })
        : undefined,
    );
    renderApp('/admin/api-keys');
    fireEvent.click(await screen.findByRole('button', { name: 'Ingest report Line 1 gateway' }));
    const dialog = screen.getByRole('dialog', { name: 'Ingest report of Line 1 gateway' });
    expect(
      await within(dialog).findByText(/1,200 readings stored, 3 duplicates ignored, 0 requests/),
    ).toBeTruthy();
    expect(within(dialog).getByText('Sensor not configured on the asset: 2')).toBeTruthy();
    const row = within(dialog).getByRole('row', { name: /PUMP-03/ });
    expect(within(row).getByText('presure')).toBeTruthy();
    expect(within(row).getByText('REST')).toBeTruthy();
  });

  test('an empty report says so', async () => {
    const key = apiKey({ revoked_at: '2026-11-19T09:00:00.000Z' });
    keysServer([key], (req) =>
      req.url.endsWith('/ingest-report')
        ? json({
            since: null,
            accepted: 0,
            duplicates: 0,
            rejected: {},
            rate_limited: 0,
            recent: [],
          })
        : undefined,
    );
    renderApp('/admin/api-keys');
    fireEvent.click(await screen.findByLabelText('Show revoked'));
    // Revoked keys keep their report.
    fireEvent.click(await screen.findByRole('button', { name: 'Ingest report Line 1 gateway' }));
    expect(
      await screen.findByText('Nothing received with this key since the server started.'),
    ).toBeTruthy();
  });
});
