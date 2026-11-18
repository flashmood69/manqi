// @vitest-environment jsdom
// The sync screens (DECISIONS B-85): the indicator, the Sync page with "Needs attention" (copy,
// save photo, discard) and the outbox warnings.
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_COMPLETION_SETTINGS } from '../../../shared/domain/completion.ts';
import { DEFAULT_INVENTORY_SETTINGS } from '../../../shared/domain/inventory.ts';
import type { UserRole } from '../../../shared/domain/permissions.ts';
import { DEFAULT_WORK_ORDER_SETTINGS } from '../../../shared/domain/workorder.ts';
import type { SyncOp, SyncPull } from '../../../shared/schemas/sync.ts';
import type { WorkOrderListItem } from '../../../shared/schemas/work-orders.ts';
import { closeOfflineDb, offlineDb } from '../../offline/db.ts';
import { enqueueOp, listOutbox, markRejected } from '../../offline/outbox.ts';
import { replaceSnapshot } from '../../offline/snapshot.ts';
import { type FakeRequest, fakeServer, json, renderApp } from '../../testing.tsx';
import { SITE_A } from '../assets/fake.ts';

const ME = '019a8c7e-0000-7000-8000-0000000000e1';
const WO_ID = '019a8c7e-0000-7000-8000-0000000000d1';
const STAMP = '2026-11-18T08:00:00.000Z';

const WO = {
  id: WO_ID,
  number: 7,
  site_id: SITE_A.id,
  title: 'Replace seal',
  status: 'in_progress',
  hold_reason: null,
  assignee_id: ME,
  kind: 'corrective',
} as WorkOrderListItem;

function pkg(): SyncPull {
  return {
    server_time: STAMP,
    user: {
      id: ME,
      email: 'technician@example.test',
      name: 'Test technician',
      role: 'technician',
      site_ids: [SITE_A.id],
      is_password_temporary: false,
    },
    sites: [SITE_A],
    settings: {
      work_orders: DEFAULT_WORK_ORDER_SETTINGS,
      completion: DEFAULT_COMPLETION_SETTINGS,
      inventory: DEFAULT_INVENTORY_SETTINGS,
    },
    work_orders: [WO],
    checklist_items: [],
    events: [],
    part_movements: [],
    assets: [],
    asset_parts: [],
    parts: [],
    lookups: [],
  };
}

let n = 0;
function op(type: SyncOp['type'], payload: Record<string, unknown>): SyncOp {
  n += 1;
  return {
    op_id: `019a8c7e-0000-7000-8000-${String(n).padStart(12, '0')}`,
    type,
    wo_id: WO_ID,
    payload,
    created_at: STAMP,
  };
}

/** A note the server refused because the work order was cancelled. */
async function refusedNote(body = 'Replaced the gasket.') {
  const note = op('add_note', { body });
  await enqueueOp(note, new Date());
  await markRejected(note.op_id, {
    error: { code: 'WO_CLOSED', message: 'Closed.', details: {} },
    work_order: { ...WO, status: 'cancelled' },
    at: STAMP,
  });
  return note;
}

/** The server: pulls work; pushes fail (no network) unless `push` says otherwise. */
function server(
  options: { role?: UserRole; push?: (req: FakeRequest) => Response | undefined } = {},
) {
  return fakeServer(
    options.role ?? 'technician',
    (req) => {
      if (req.url === '/api/v1/sync/pull') return json(pkg());
      if (req.url === '/api/v1/sync/push') {
        return options.push?.(req) ?? Promise.reject(new TypeError('Failed to fetch'));
      }
      if (req.url.startsWith('/api/v1/notifications')) {
        return json({ items: [], total: 0, unread: 0 });
      }
      return undefined;
    },
    { siteIds: [SITE_A.id] },
  );
}

beforeEach(async () => {
  await closeOfflineDb();
  vi.stubGlobal('indexedDB', new IDBFactory());
  // The signed-in technician's own package: their outbox is theirs (B-86).
  await replaceSnapshot(pkg(), new Date());
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: vi.fn(() => 'blob:photo'),
      revokeObjectURL: vi.fn(),
    }),
  );
});
afterEach(async () => {
  cleanup();
  await closeOfflineDb();
  vi.unstubAllGlobals();
});

describe('the indicator', () => {
  test('says when changes need attention and opens the Sync page', async () => {
    await refusedNote();
    server();
    const router = renderApp('/my-work');
    const indicators = await screen.findAllByRole('link', {
      name: 'Sync: 1 change needs attention',
    });
    fireEvent.click(indicators[0] as HTMLElement);
    await waitFor(() => expect(router.state.location.pathname).toBe('/sync'));
  });

  test('says how many changes wait while they cannot be sent', async () => {
    await enqueueOp(op('add_note', { body: 'Waiting.' }), new Date());
    server();
    renderApp('/my-work');
    expect(
      (await screen.findAllByRole('link', { name: 'Sync: 1 change waiting' })).length,
    ).toBeGreaterThan(0);
  });

  test('everything saved', async () => {
    server({ push: () => undefined });
    renderApp('/my-work');
    expect(
      (await screen.findAllByRole('link', { name: 'Sync: everything saved' })).length,
    ).toBeGreaterThan(0);
  });

  test('not shown to those who do not work offline, and /sync sends them on', async () => {
    server({ role: 'requester' });
    const router = renderApp('/sync');
    await waitFor(() => expect(router.state.location.pathname).not.toBe('/sync'));
    expect(screen.queryByRole('link', { name: /^Sync:/ })).toBeNull();
  });
});

describe('needs attention', () => {
  test('shows what the change was, why it was refused and the work order now', async () => {
    await refusedNote();
    server();
    renderApp('/sync');
    const list = await screen.findByRole('list', { name: 'Needs attention' });
    const item = within(list).getByRole('listitem');
    expect(within(item).getByText('WO-000007 · Replace seal')).toBeTruthy();
    expect(within(item).getByText('Note: Replaced the gasket.')).toBeTruthy();
    expect(within(item).getByText('Why: The work order was closed or cancelled.')).toBeTruthy();
    expect(within(item).getByText('Work order now: Cancelled')).toBeTruthy();
    expect(within(item).getByRole('link', { name: 'Open WO-000007' }).getAttribute('href')).toBe(
      `/work-orders/${WO_ID}`,
    );
  });

  test('Copy puts the change on the clipboard', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await refusedNote();
    server();
    renderApp('/sync');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Copy: Note: Replaced the gasket.' }),
    );
    expect(await screen.findByText('Copied.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('WO-000007 Replace seal\nNote: Replaced the gasket.'),
    );
  });

  test('when the clipboard is not available, says to select the text', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('denied')) },
    });
    await refusedNote();
    server();
    renderApp('/sync');
    fireEvent.click(await screen.findByRole('button', { name: /^Copy:/ }));
    expect(await screen.findByText(/Select the text and copy it/)).toBeTruthy();
  });

  test('Discard asks first, then removes the change from the device', async () => {
    const note = await refusedNote();
    server();
    renderApp('/sync');
    fireEvent.click(await screen.findByRole('button', { name: /^Discard:/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Discard this change?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await listOutbox()).map((e) => e.op.op_id)).toEqual([note.op_id]);

    fireEvent.click(screen.getByRole('button', { name: /^Discard:/ }));
    const again = await screen.findByRole('dialog', { name: 'Discard this change?' });
    fireEvent.click(within(again).getByRole('button', { name: 'Discard' }));
    expect(await screen.findByText('Nothing needs attention.')).toBeTruthy();
    expect(await listOutbox()).toEqual([]);
  });

  test('a refused photo is shown and can be saved; discarding removes the photo too', async () => {
    const photo = op('attach_photo', { file_id: '019a8c7e-0000-7000-8000-0000000000aa' });
    await enqueueOp(photo, new Date(), {
      file_id: '019a8c7e-0000-7000-8000-0000000000aa',
      blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
    });
    await markRejected(photo.op_id, {
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'Too large', details: {} },
      work_order: null,
      at: STAMP,
    });
    server();
    renderApp('/sync');
    const save = await screen.findByRole('link', { name: 'Save photo of WO-000007' });
    expect(save.getAttribute('href')).toBe('blob:photo');
    expect(save.getAttribute('download')).toMatch(/^WO-000007-.*\.jpg$/);
    expect(screen.getByRole('img', { name: 'Photo' })).toBeTruthy();
    expect(screen.getByText('Why: The photo is too large.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Discard: Photo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Discard this change?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' }));
    await waitFor(async () => expect(await listOutbox()).toEqual([]));
    expect(await (await offlineDb()).get('photos', '019a8c7e-0000-7000-8000-0000000000aa')).toBe(
      undefined,
    );
  });
});

describe('the Sync page and warnings', () => {
  test('waiting changes, the retry, and Sync now', async () => {
    await enqueueOp(op('add_note', { body: 'Waiting.' }), new Date());
    const requests = server();
    renderApp('/sync');
    expect(await screen.findByText('1 change waiting to be sent.')).toBeTruthy();
    expect(await screen.findByText(/Could not reach the server/)).toBeTruthy();
    expect(screen.getByText('Not saved to the server yet in this session.')).toBeTruthy();
    const pushes = () => requests.filter((r) => r.url === '/api/v1/sync/push').length;
    const before = pushes();
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(pushes()).toBe(before + 1));
  });

  test('everything saved, with the time of the last sync', async () => {
    server({ push: () => undefined });
    renderApp('/sync');
    expect(await screen.findByText('Everything is saved.')).toBeTruthy();
    expect(await screen.findByText(/^Last saved to the server:/)).toBeTruthy();
    expect(screen.getByText('Nothing needs attention.')).toBeTruthy();
  });

  test('changes older than 24 hours warn on My work, with the way to Sync', async () => {
    await enqueueOp(op('add_note', { body: 'Old.' }), new Date(Date.now() - 25 * 60 * 60 * 1000));
    server();
    renderApp('/my-work');
    expect(await screen.findByText(/waited more than 24 hours/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Sync' }).getAttribute('href')).toBe('/sync');
  });
});

describe('the indicator offline', () => {
  test('names the waiting changes once', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    try {
      await enqueueOp(op('add_note', { body: 'Waiting.' }), new Date());
      server();
      renderApp('/my-work');
      expect(
        (await screen.findAllByRole('link', { name: 'Sync: offline · 1 change waiting' })).length,
      ).toBeGreaterThan(0);
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    }
  });
});
