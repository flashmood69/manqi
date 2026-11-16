// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Notification, NotificationList } from '../../../shared/schemas/notifications.ts';
import { fakeServer, json, renderApp } from '../../testing.tsx';
import { notificationPath, notificationText } from './common.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const WO_ID = '019a8c7e-0000-7000-8000-0000000000b1';

function notification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: '019a8c7e-0000-7000-8000-0000000000a1',
    kind: 'wo_assigned',
    site_id: '019a8c7e-0000-7000-8000-00000000000a',
    site_time_zone: 'Europe/Rome',
    entity_type: 'work_order',
    entity_id: WO_ID,
    params: { number: 'WO-000042', title: 'Replace seal' },
    created_at: '2026-11-16T09:00:00.000Z',
    read_at: null,
    ...overrides,
  };
}

const UNREAD = notification();
const READ = notification({
  id: '019a8c7e-0000-7000-8000-0000000000a2',
  kind: 'low_stock',
  site_id: null,
  site_time_zone: null,
  entity_type: 'part',
  entity_id: '019a8c7e-0000-7000-8000-0000000000c1',
  params: { part: 'BRG-6204', site: 'North plant', on_hand: 2, reorder_point: 5 },
  read_at: '2026-11-16T09:30:00.000Z',
});

/** A fake API holding `items`; mark read and read-all change them in place. */
function notificationServer(items: Notification[]) {
  return fakeServer('technician', ({ url, method }) => {
    if (method === 'GET' && url.startsWith('/api/v1/notifications?')) {
      const unreadOnly = url.includes('unread=true');
      const shown = items.filter((n) => !unreadOnly || n.read_at === null);
      const body: NotificationList = {
        items: shown,
        total: shown.length,
        unread: items.filter((n) => n.read_at === null).length,
      };
      return json(body);
    }
    if (method === 'POST' && url === '/api/v1/notifications/read-all') {
      const unread = items.filter((n) => n.read_at === null);
      for (const n of unread) n.read_at = '2026-11-16T10:00:00.000Z';
      return json({ marked: unread.length });
    }
    const read = /^\/api\/v1\/notifications\/([^/]+)\/read$/.exec(url);
    if (method === 'POST' && read) {
      const n = items.find((i) => i.id === read[1]) as Notification;
      n.read_at = '2026-11-16T10:00:00.000Z';
      return json(n);
    }
    return undefined;
  });
}

describe('messages and targets', () => {
  test('each kind renders its message from params', () => {
    expect(notificationText(UNREAD)).toBe('WO-000042 was assigned to you: Replace seal');
    expect(notificationText(READ)).toBe(
      'Low stock of BRG-6204 at North plant: 2 on hand, reorder point 5',
    );
  });

  test('each entity type opens its page', () => {
    const id = WO_ID;
    expect(notificationPath({ entity_type: 'work_order', entity_id: id })).toBe(
      `/work-orders/${id}`,
    );
    expect(notificationPath({ entity_type: 'work_request', entity_id: id })).toBe(
      `/requests/${id}`,
    );
    expect(notificationPath({ entity_type: 'part', entity_id: id })).toBe(`/parts/${id}`);
    expect(notificationPath({ entity_type: 'alert', entity_id: id })).toBe('/alerts');
  });
});

describe('the bell', () => {
  test('shows the unread count and links to the list', async () => {
    notificationServer([UNREAD, { ...UNREAD, id: '019a8c7e-0000-7000-8000-0000000000a3' }]);
    renderApp('/my-work');
    const bells = await screen.findAllByRole('link', { name: 'Notifications: 2 unread' });
    // Sidebar (desktop) and header (phone).
    expect(bells).toHaveLength(2);
    expect(bells[0]?.getAttribute('href')).toBe('/notifications');
  });

  test('without unread notifications it shows no count', async () => {
    notificationServer([{ ...READ }]);
    renderApp('/my-work');
    expect(await screen.findAllByRole('link', { name: 'Notifications' })).toHaveLength(2);
  });
});

describe('/notifications', () => {
  test('unread first; all on request; times in the site’s zone', async () => {
    const requests = notificationServer([{ ...UNREAD }, { ...READ }]);
    renderApp('/notifications');
    expect(
      await screen.findByRole('button', { name: /WO-000042 was assigned to you/ }),
    ).toBeTruthy();
    expect(screen.getByText('Nov 16, 2026, 10:00 AM')).toBeTruthy();
    expect(screen.queryByText(/Low stock of BRG-6204/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(await screen.findByText(/Low stock of BRG-6204/)).toBeTruthy();
    expect(requests.some((r) => r.url.includes('unread=false'))).toBe(true);
  });

  test('opening one marks it read and goes to its record', async () => {
    const requests = notificationServer([{ ...UNREAD }]);
    const router = renderApp('/notifications');
    fireEvent.click(await screen.findByRole('button', { name: /WO-000042 was assigned/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/work-orders/${WO_ID}`));
    expect(requests).toContainEqual({
      method: 'POST',
      url: `/api/v1/notifications/${UNREAD.id}/read`,
      body: {},
    });
  });

  test('opening a read one does not mark it again', async () => {
    const requests = notificationServer([{ ...READ }]);
    const router = renderApp('/notifications');
    fireEvent.click(await screen.findByRole('button', { name: 'All' }));
    fireEvent.click(await screen.findByRole('button', { name: /Low stock of BRG-6204/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/parts/${READ.entity_id}`));
    expect(requests.some((r) => r.method === 'POST')).toBe(false);
  });

  test('mark all as read empties the unread list', async () => {
    const requests = notificationServer([{ ...UNREAD }]);
    renderApp('/notifications');
    await screen.findByRole('button', { name: /WO-000042/ });
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    expect(await screen.findByText('No unread notifications.')).toBeTruthy();
    expect(requests.some((r) => r.url === '/api/v1/notifications/read-all')).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Mark all as read' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
