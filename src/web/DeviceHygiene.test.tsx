// @vitest-environment jsdom
// Device hygiene (ARCHITECTURE §9, §10, DECISIONS B-86): the wipe at sign-out with the
// unsent-changes confirmation, another user's changes when a session starts, opening without a
// connection, and ending a session that was signed out offline.
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_COMPLETION_SETTINGS } from '../shared/domain/completion.ts';
import { DEFAULT_INVENTORY_SETTINGS } from '../shared/domain/inventory.ts';
import { DEFAULT_WORK_ORDER_SETTINGS } from '../shared/domain/workorder.ts';
import type { SessionUser } from '../shared/schemas/auth.ts';
import type { SyncOp, SyncPull } from '../shared/schemas/sync.ts';
import type { WorkOrderListItem } from '../shared/schemas/work-orders.ts';
import { SITE_A } from './features/assets/fake.ts';
import { closeOfflineDb } from './offline/db.ts';
import { readDevice } from './offline/device.ts';
import { enqueueOp, listOutbox } from './offline/outbox.ts';
import { readWorkPackage, replaceSnapshot } from './offline/snapshot.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from './testing.tsx';

/** The signed-in user of fakeServer(). */
const ME = '019a8c7e-0000-7000-8000-0000000000e1';
const TESS: SessionUser = {
  id: '019a8c7e-0000-7000-8000-0000000000e9',
  email: 'tess@example.test',
  name: 'Tess Tech',
  role: 'technician',
  site_ids: [SITE_A.id],
  is_password_temporary: false,
};
const HOUR = 60 * 60 * 1000;

function pkg(user: SessionUser): SyncPull {
  return {
    server_time: new Date().toISOString(),
    user,
    sites: [SITE_A],
    settings: {
      work_orders: DEFAULT_WORK_ORDER_SETTINGS,
      completion: DEFAULT_COMPLETION_SETTINGS,
      inventory: DEFAULT_INVENTORY_SETTINGS,
    },
    work_orders: [
      {
        id: '019a8c7e-0000-7000-8000-0000000000d1',
        number: 7,
        site_id: SITE_A.id,
        title: 'Replace seal',
        status: 'open',
        hold_reason: null,
        priority: 'high',
        due_on: null,
        asset_code: null,
        assignee_id: user.id,
      } as WorkOrderListItem,
    ],
    checklist_items: [],
    events: [],
    part_movements: [],
    assets: [],
    asset_parts: [],
    parts: [],
    lookups: [],
  };
}

const me = (): SessionUser => ({
  ...TESS,
  id: ME,
  email: 'technician@example.test',
  name: 'Test technician',
});

function note(): SyncOp {
  return {
    op_id: '019a8c7e-0000-7000-8000-000000000101',
    type: 'add_note',
    wo_id: '019a8c7e-0000-7000-8000-0000000000d1',
    payload: { body: 'Unsent.' },
    created_at: new Date().toISOString(),
  };
}

/** A server where pushes cannot get through (changes stay unsent) unless `push` answers. */
function server(
  options: {
    me?: (req: FakeRequest) => Response | Promise<Response> | undefined;
    push?: () => Response;
    pull?: SessionUser;
  } = {},
) {
  return fakeServer(
    'technician',
    (req) => {
      if (req.url === '/api/v1/sync/pull') return json(pkg(options.pull ?? me()));
      if (req.url === '/api/v1/sync/push') {
        return options.push?.() ?? Promise.reject(new TypeError('Failed to fetch'));
      }
      if (req.url === '/api/v1/auth/logout') return new Response(null, { status: 204 });
      if (req.url.startsWith('/api/v1/notifications')) {
        return json({ items: [], total: 0, unread: 0 });
      }
      return undefined;
    },
    { siteIds: [SITE_A.id], ...(options.me ? { me: options.me } : {}) },
  );
}

const offlineMe = () => Promise.reject(new TypeError('Failed to fetch'));

async function signOutButton() {
  const buttons = await screen.findAllByRole('button', { name: 'Sign out' });
  return buttons[0] as HTMLElement;
}

beforeEach(async () => {
  localStorage.clear();
  await closeOfflineDb();
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(async () => {
  cleanup();
  await closeOfflineDb();
  vi.unstubAllGlobals();
});

describe('signing out', () => {
  test('with nothing unsent: the device is wiped and the session ends', async () => {
    const requests = server({ push: () => json({ results: [] }) });
    const router = renderApp('/my-work');
    await screen.findByRole('link', { name: /Replace seal/ });
    fireEvent.click(await signOutButton());
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(requests.some((r) => r.url === '/api/v1/auth/logout')).toBe(true);
    expect(await readDevice()).toMatchObject({ owner_id: null, pending: 0, rejected: 0 });
  });

  test('with unsent changes the user confirms first; Cancel keeps everything', async () => {
    await replaceSnapshot(pkg(me()), new Date());
    await enqueueOp(note(), new Date());
    const requests = server();
    const router = renderApp('/my-work');
    await screen.findByRole('link', { name: /Replace seal/ });
    fireEvent.click(await signOutButton());
    const dialog = await screen.findByRole('dialog', { name: 'Sign out?' });
    expect(within(dialog).getByText('1 change has not been sent yet.')).toBeTruthy();
    expect(within(dialog).getByText(/removes your work and these changes/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.state.location.pathname).toBe('/my-work');
    expect(requests.some((r) => r.url === '/api/v1/auth/logout')).toBe(false);
    expect(await listOutbox()).toHaveLength(1);

    fireEvent.click(await signOutButton());
    const again = await screen.findByRole('dialog', { name: 'Sign out?' });
    fireEvent.click(within(again).getByRole('button', { name: 'Remove and sign out' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await listOutbox()).toEqual([]);
    expect(await readWorkPackage(ME)).toBeNull();
  });

  test('Sync now in the dialog sends the changes; then a plain sign-out is offered', async () => {
    await replaceSnapshot(pkg(me()), new Date());
    await enqueueOp(note(), new Date());
    let reachable = false;
    server({
      push: () => {
        if (!reachable) throw new TypeError('Failed to fetch');
        return json({ results: [{ op_id: note().op_id, result: 'applied' }] });
      },
    });
    renderApp('/my-work');
    await screen.findByRole('link', { name: /Replace seal/ });
    fireEvent.click(await signOutButton());
    const dialog = await screen.findByRole('dialog', { name: 'Sign out?' });
    reachable = true;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sync now' }));
    expect(await within(dialog).findByText(/Everything has been sent/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  test('without a connection: wiped now, the server session is ended at the next start', async () => {
    const requests = server({ push: () => json({ results: [] }) });
    vi.stubGlobal(
      'fetch',
      (
        (original) => (url: string, init?: RequestInit) =>
          url === '/api/v1/auth/logout'
            ? Promise.reject(new TypeError('Failed to fetch'))
            : original(url, init)
      )(globalThis.fetch),
    );
    const router = renderApp('/my-work');
    await screen.findByRole('link', { name: /Replace seal/ });
    fireEvent.click(await signOutButton());
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(localStorage.getItem('manqi.logout_pending')).toBe('1');
    cleanup();

    const next = server({ push: () => json({ results: [] }) });
    renderApp('/my-work');
    await waitFor(() => expect(next.findIndex((r) => r.url === '/api/v1/auth/logout')).toBe(0));
    expect(localStorage.getItem('manqi.logout_pending')).toBeNull();
    expect(requests.length).toBeGreaterThan(0);
  });
});

describe('another user on this device', () => {
  test('their package without unsent changes is removed silently', async () => {
    await replaceSnapshot(pkg(TESS), new Date());
    server({ push: () => json({ results: [] }) });
    renderApp('/my-work');
    await screen.findByRole('link', { name: /Replace seal/ });
    expect((await readDevice()).owner_id).toBe(ME);
  });

  test('their unsent changes: never sent with this account; remove them or sign out', async () => {
    await replaceSnapshot(pkg(TESS), new Date());
    await enqueueOp(note(), new Date());
    const requests = server({ push: () => json({ results: [] }) });
    const router = renderApp('/my-work');
    expect(
      await screen.findByRole('heading', { name: 'Changes of another user on this device' }),
    ).toBeTruthy();
    expect(
      screen.getByText('This device holds 1 change of Tess Tech that has not been sent.'),
    ).toBeTruthy();
    expect(requests.some((r) => r.url.startsWith('/api/v1/sync/'))).toBe(false);

    // Signing out keeps Tess's changes for her.
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await listOutbox()).toHaveLength(1);
    expect((await readDevice()).owner_id).toBe(TESS.id);
    cleanup();

    server({ push: () => json({ results: [] }) });
    renderApp('/my-work');
    fireEvent.click(await screen.findByRole('button', { name: 'Remove them and continue' }));
    await screen.findByRole('link', { name: /Replace seal/ });
    expect(await listOutbox()).toEqual([]);
    expect((await readDevice()).owner_id).toBe(ME);
  });
});

describe('opening without a connection', () => {
  test('a recent package opens My work as its user, from the device', async () => {
    await replaceSnapshot(pkg(me()), new Date(Date.now() - 2 * HOUR));
    server({ me: offlineMe });
    renderApp('/my-work');
    expect(await screen.findByRole('link', { name: /Replace seal/ })).toBeTruthy();
  });

  test('a package older than 14 days, or none, does not open', async () => {
    await replaceSnapshot(pkg(me()), new Date(Date.now() - 15 * 24 * HOUR));
    server({ me: offlineMe });
    renderApp('/my-work');
    expect(await screen.findByRole('alert')).toBeTruthy();
    cleanup();
    await closeOfflineDb();
    vi.stubGlobal('indexedDB', new IDBFactory());
    server({ me: offlineMe });
    renderApp('/my-work');
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  test('an error answer of the server is not a missing connection', async () => {
    await replaceSnapshot(pkg(me()), new Date());
    server({ me: () => apiError(502, 'BAD_GATEWAY') });
    renderApp('/my-work');
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  test('back online: a session that ended sends the user to sign in, keeping the work', async () => {
    await replaceSnapshot(pkg(me()), new Date());
    await enqueueOp(note(), new Date());
    let connected = false;
    server({
      me: () => (connected ? apiError(401, 'UNAUTHENTICATED') : offlineMe()),
    });
    const router = renderApp('/my-work');
    await screen.findByRole('link', { name: /Replace seal/ });
    connected = true;
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await listOutbox()).toHaveLength(1);
  });
});

describe('signing in after an offline sign-out', () => {
  test('the earlier session is ended before the new one starts', async () => {
    localStorage.setItem('manqi.logout_pending', '1');
    const requests = server({ me: () => apiError(401, 'UNAUTHENTICATED') });
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (url === '/api/v1/setup') return Promise.resolve(json({ needed: false }));
      if (url !== '/api/v1/auth/login') return original(url, init);
      requests.push({ method: 'POST', url, body: undefined });
      return Promise.resolve(json({ user: me() }));
    });
    renderApp('/login');
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'technician@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(requests.some((r) => r.url === '/api/v1/auth/login')).toBe(true));
    const order = requests
      .map((r) => r.url)
      .filter((u) => u === '/api/v1/auth/logout' || u === '/api/v1/auth/login');
    expect(order.slice(0, 2)).toEqual(['/api/v1/auth/logout', '/api/v1/auth/login']);
    expect(localStorage.getItem('manqi.logout_pending')).toBeNull();
  });
});
