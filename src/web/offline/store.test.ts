// The offline store on fake-indexeddb (DECISIONS B-82): snapshot replacement and reads, the
// outbox and its photos.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SyncOp, SyncPull } from '../../shared/schemas/sync.ts';
import type { WorkOrderListItem } from '../../shared/schemas/work-orders.ts';
import { closeOfflineDb } from './db.ts';
import { enqueueOp, getPhoto, listOutbox, outboxSummary, removeOps } from './outbox.ts';
import { readWorkPackage, replaceSnapshot } from './snapshot.ts';

const ME = '019a8c7e-0000-7000-8000-0000000000e1';
const OTHER = '019a8c7e-0000-7000-8000-0000000000e2';
const NOW = new Date('2026-11-18T12:00:00.000Z');

beforeEach(async () => {
  await closeOfflineDb();
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(async () => {
  await closeOfflineDb();
  vi.unstubAllGlobals();
});

function wo(id: string, number: number): WorkOrderListItem {
  return { id, number, title: `Work ${number}`, site_id: 's1' } as WorkOrderListItem;
}

function pkg(userId: string, overrides: Partial<SyncPull> = {}): SyncPull {
  return {
    server_time: NOW.toISOString(),
    user: {
      id: userId,
      email: 'tech@example.test',
      name: 'Tech',
      role: 'technician',
      site_ids: ['s1'],
      is_password_temporary: false,
    },
    sites: [],
    settings: {} as SyncPull['settings'],
    work_orders: [],
    checklist_items: [],
    events: [],
    part_movements: [],
    assets: [],
    asset_parts: [],
    parts: [],
    lookups: [],
    ...overrides,
  };
}

function op(n: number): SyncOp {
  return {
    op_id: `019a8c7e-0000-7000-8000-00000000000${n}`,
    type: 'add_note',
    wo_id: 'w1',
    payload: { body: `Note ${n}` },
    created_at: NOW.toISOString(),
  };
}

describe('the snapshot', () => {
  test('nothing is stored at first', async () => {
    expect(await readWorkPackage(ME)).toBeNull();
  });

  test('is read back in the server’s order, with when it was pulled', async () => {
    // The server's order (most urgent first) differs from the key order.
    const pulled = pkg(ME, {
      work_orders: [wo('w2', 2), wo('w1', 1)],
      checklist_items: [
        { id: 'c2', wo_id: 'w1', sort_order: 2 },
        { id: 'c1', wo_id: 'w1', sort_order: 1 },
      ] as SyncPull['checklist_items'],
      events: [
        { id: 'e2', wo_id: 'w1', occurred_at: '2026-11-18T09:00:00.000Z' },
        { id: 'e1', wo_id: 'w1', occurred_at: '2026-11-18T08:00:00.000Z' },
      ] as SyncPull['events'],
      lookups: [
        { id: 'l2', category: 'unit', sort_order: 1, code: 'B' },
        { id: 'l1', category: 'labor_category', sort_order: 2, code: 'A' },
      ] as SyncPull['lookups'],
      parts: [
        { id: 'p1', code: 'Z-1' },
        { id: 'p2', code: 'A-1' },
      ] as SyncPull['parts'],
    });
    await replaceSnapshot(pulled, NOW);
    const stored = await readWorkPackage(ME);
    expect(stored?.pulled_at).toBe(NOW.toISOString());
    expect(stored?.user.id).toBe(ME);
    expect(stored?.work_orders.map((w) => w.id)).toEqual(['w2', 'w1']);
    expect(stored?.checklist_items.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(stored?.events.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(stored?.lookups.map((l) => l.id)).toEqual(['l1', 'l2']);
    expect(stored?.parts.map((p) => p.id)).toEqual(['p2', 'p1']);
    expect(stored).not.toHaveProperty('work_order_ids');
  });

  test('is replaced as a whole: rows not in the new package are gone', async () => {
    await replaceSnapshot(pkg(ME, { work_orders: [wo('w1', 1), wo('w2', 2)] }), NOW);
    await replaceSnapshot(pkg(ME, { work_orders: [wo('w3', 3)] }), NOW);
    expect((await readWorkPackage(ME))?.work_orders.map((w) => w.id)).toEqual(['w3']);
  });

  test('another user’s package counts as none', async () => {
    await replaceSnapshot(pkg(OTHER, { work_orders: [wo('w1', 1)] }), NOW);
    expect(await readWorkPackage(ME)).toBeNull();
    expect(await readWorkPackage(OTHER)).not.toBeNull();
  });

  test('a new package leaves the outbox and its photos alone', async () => {
    const blob = new Blob(['jpeg'], { type: 'image/jpeg' });
    await enqueueOp(op(1), NOW, { file_id: 'f1', blob });
    await replaceSnapshot(pkg(ME), NOW);
    expect(await listOutbox()).toHaveLength(1);
    expect(await getPhoto('f1')).not.toBeNull();
  });
});

describe('the outbox', () => {
  test('keeps ops in the order they were queued; the same op_id is queued once', async () => {
    await enqueueOp(op(2), NOW);
    await enqueueOp(op(1), NOW);
    await enqueueOp(op(2), new Date(NOW.getTime() + 1000));
    const entries = await listOutbox();
    expect(entries.map((e) => e.op.op_id)).toEqual([op(2).op_id, op(1).op_id]);
    expect(entries[0]?.queued_at).toBe(NOW.toISOString());
  });

  test('an op and its photo are stored together and removed together', async () => {
    const blob = new Blob(['x'.repeat(1000)], { type: 'image/jpeg' });
    await enqueueOp(op(1), NOW, { file_id: 'f1', blob });
    await enqueueOp(op(2), NOW);
    const [withPhoto] = await listOutbox();
    expect(withPhoto?.photo_file_id).toBe('f1');
    expect(withPhoto?.size_bytes).toBeGreaterThan(1000);
    expect((await getPhoto('f1'))?.size).toBe(1000);

    await removeOps([op(1).op_id, 'not-queued']);
    expect((await listOutbox()).map((e) => e.op.op_id)).toEqual([op(2).op_id]);
    expect(await getPhoto('f1')).toBeNull();
    await removeOps([op(2).op_id]);
    expect(await listOutbox()).toEqual([]);
  });

  test('summarizes count, size and age', async () => {
    expect(await outboxSummary(NOW)).toMatchObject({ count: 0, bytes: 0, oldest_at: null });
    await enqueueOp(op(1), new Date('2026-11-17T08:00:00.000Z'));
    await enqueueOp(op(2), NOW);
    const summary = await outboxSummary(NOW);
    expect(summary).toMatchObject({
      count: 2,
      oldest_at: '2026-11-17T08:00:00.000Z',
      too_old: true,
      too_large: false,
    });
    expect(summary.bytes).toBeGreaterThan(0);
  });

  test('survives closing and reopening the database (an app restart)', async () => {
    await enqueueOp(op(1), NOW);
    await replaceSnapshot(pkg(ME, { work_orders: [wo('w1', 1)] }), NOW);
    await closeOfflineDb();
    expect((await listOutbox()).map((e) => e.op.op_id)).toEqual([op(1).op_id]);
    expect((await readWorkPackage(ME))?.work_orders).toHaveLength(1);
  });
});
