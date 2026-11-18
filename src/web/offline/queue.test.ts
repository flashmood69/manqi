// Queuing a change (DECISIONS B-83): the local check, a retried tap, nothing stored, and the
// transition bodies of the shared dialogs.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_COMPLETION_SETTINGS } from '../../shared/domain/completion.ts';
import { DEFAULT_INVENTORY_SETTINGS } from '../../shared/domain/inventory.ts';
import { DEFAULT_WORK_ORDER_SETTINGS } from '../../shared/domain/workorder.ts';
import type { SessionUser } from '../../shared/schemas/auth.ts';
import type { SyncPull } from '../../shared/schemas/sync.ts';
import type { WorkOrderListItem } from '../../shared/schemas/work-orders.ts';
import { ApiError } from '../lib/api.ts';
import { closeOfflineDb } from './db.ts';
import { listOutbox } from './outbox.ts';
import { queueOp } from './queue.ts';
import { replaceSnapshot } from './snapshot.ts';
import { queuedTransition } from './useQueueOp.ts';

const NOW = new Date('2026-11-18T12:00:00.000Z');
const WO = '019a8c7e-0000-7000-8000-0000000000d1';
const USER: SessionUser = {
  id: '019a8c7e-0000-7000-8000-0000000000e1',
  email: 'tess@example.test',
  name: 'Tess',
  role: 'technician',
  site_ids: ['s1'],
  is_password_temporary: false,
};

function pkg(): SyncPull {
  return {
    server_time: NOW.toISOString(),
    user: USER,
    sites: [],
    settings: {
      work_orders: DEFAULT_WORK_ORDER_SETTINGS,
      completion: DEFAULT_COMPLETION_SETTINGS,
      inventory: DEFAULT_INVENTORY_SETTINGS,
    },
    work_orders: [
      { id: WO, site_id: 's1', status: 'open', assignee_id: USER.id } as WorkOrderListItem,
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

const OP = '019a8c7e-0000-7000-8000-000000000001';

beforeEach(async () => {
  await closeOfflineDb();
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(async () => {
  await closeOfflineDb();
  vi.unstubAllGlobals();
});

describe('queueOp', () => {
  test('nothing stored for the user: refused as not found', async () => {
    await expect(
      queueOp({ user: USER, opId: OP, type: 'start', woId: WO, payload: {}, now: NOW }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });

  test('a retried tap (the same op_id) is queued once, even when it would now be refused', async () => {
    await replaceSnapshot(pkg(), NOW);
    const start = { user: USER, opId: OP, type: 'start' as const, woId: WO, payload: {}, now: NOW };
    await queueOp(start);
    // Locally the work is in progress now, so a second start would be refused; as the same op it
    // is simply already there.
    await queueOp(start);
    expect((await listOutbox()).map((e) => e.op.op_id)).toEqual([OP]);
  });

  test('a change the local rules refuse throws the server’s error and is not queued', async () => {
    await replaceSnapshot(pkg(), NOW);
    const error = await queueOp({
      user: USER,
      opId: OP,
      type: 'complete',
      woId: WO,
      payload: {},
      now: NOW,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'WO_INVALID_TRANSITION' });
    expect(await listOutbox()).toEqual([]);
  });
});

describe('queuedTransition', () => {
  test('field transitions go to the outbox with their payload; others are refused', async () => {
    const queue = vi.fn(() => Promise.resolve());
    const send = queuedTransition(queue, WO);
    await send({ op_id: OP, transition: 'hold', hold_reason: 'parts' });
    expect(queue).toHaveBeenCalledWith({
      opId: OP,
      type: 'hold',
      woId: WO,
      payload: { hold_reason: 'parts' },
    });
    await expect(send({ op_id: OP, transition: 'verify' })).rejects.toThrow(
      'verify is not an offline command',
    );
  });
});
