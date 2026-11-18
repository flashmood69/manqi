// @vitest-environment jsdom
// The sync engine against a fake server (DECISIONS B-83): order, photos first, results,
// retries with backoff, 401 and offline.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SyncOp, SyncPull } from '../../shared/schemas/sync.ts';
import { apiError, type FakeRequest, fakeServer, json } from '../testing.tsx';
import { closeOfflineDb } from './db.ts';
import {
  getSyncStatus,
  onStoreChange,
  PULL_INTERVAL_MS,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  requestSync,
  startSync,
  stopSync,
  whenIdle,
} from './engine.ts';
import { enqueueOp, getPhoto, listOutbox } from './outbox.ts';
import { readWorkPackage, replaceSnapshot } from './snapshot.ts';

const ME = '019a8c7e-0000-7000-8000-0000000000e1';
const WO = '019a8c7e-0000-7000-8000-0000000000d1';
const NOW = new Date('2026-11-18T12:00:00.000Z');

function pkg(): SyncPull {
  return {
    server_time: NOW.toISOString(),
    user: {
      id: ME,
      email: 'technician@example.test',
      name: 'Test technician',
      role: 'technician',
      site_ids: [],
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
  };
}

let n = 0;
function op(type: SyncOp['type'] = 'add_note'): SyncOp {
  n += 1;
  return {
    op_id: `019a8c7e-0000-7000-8000-${String(n).padStart(12, '0')}`,
    type,
    wo_id: WO,
    payload: {},
    created_at: NOW.toISOString(),
  };
}

type Answer = (req: FakeRequest) => Response | Promise<Response | undefined> | undefined;

/** A server that answers pulls and applies every pushed op, unless `answer` says otherwise. */
function server(answer: Answer = () => undefined) {
  return fakeServer('technician', async (req) => {
    const own = await answer(req);
    if (own) return own;
    if (req.url === '/api/v1/sync/pull') return json(pkg());
    if (req.url === '/api/v1/sync/push') {
      const { ops } = req.body as { ops: SyncOp[] };
      return json({ results: ops.map((o) => ({ op_id: o.op_id, result: 'applied' })) });
    }
    if (req.method === 'PUT' && req.url.startsWith('/api/v1/files/')) return json({}, 201);
    return undefined;
  });
}

const pushed = (requests: FakeRequest[]) =>
  requests
    .filter((r) => r.url === '/api/v1/sync/push')
    .map((r) => (r.body as { ops: SyncOp[] }).ops.map((o) => o.op_id));

const calls = (requests: FakeRequest[]) =>
  requests.map((r) => `${r.method} ${r.url.replace(/[0-9a-f-]{36}/, ':id')}`);

async function settled() {
  await vi.waitFor(() => expect(getSyncStatus().syncing).toBe(false));
}

async function sync() {
  requestSync();
  await settled();
}

function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}

beforeEach(async () => {
  await closeOfflineDb();
  vi.stubGlobal('indexedDB', new IDBFactory());
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  // The device holds this user's package: their outbox may be sent (B-86).
  await replaceSnapshot(pkg(), NOW);
});
afterEach(async () => {
  stopSync();
  await closeOfflineDb();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('start', () => {
  test('pulls the work package and tells the screens', async () => {
    const requests = server();
    const changed = vi.fn();
    const off = onStoreChange(changed);
    const stop = startSync(ME);
    expect(getSyncStatus()).toMatchObject({ running: true, settled: false });
    await settled();
    off();
    expect(calls(requests)).toEqual(['GET /api/v1/sync/pull']);
    expect((await readWorkPackage(ME))?.user.id).toBe(ME);
    expect(changed).toHaveBeenCalled();
    expect(getSyncStatus()).toMatchObject({ settled: true, failures: 0, retry_at: null });
    stop();
    expect(getSyncStatus().running).toBe(false);
  });

  test('offline at start: nothing is sent, the engine has settled', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    const requests = server();
    startSync(ME);
    await settled();
    expect(requests).toEqual([]);
    expect(getSyncStatus()).toMatchObject({ online: false, settled: true });
  });

  test('a stopped engine ignores requests; the stopper of an old start does nothing', async () => {
    const requests = server();
    const first = startSync(ME);
    await settled();
    const second = startSync(ME);
    await settled();
    first();
    expect(getSyncStatus().running).toBe(true);
    second();
    requestSync();
    await settled();
    expect(requests.filter((r) => r.url === '/api/v1/sync/pull')).toHaveLength(2);
  });
});

describe('push', () => {
  test('ops go in queue order, then the package is pulled; applied and duplicate leave', async () => {
    const [a, b, c] = [op(), op(), op()];
    const requests = server((req) =>
      req.url === '/api/v1/sync/push'
        ? json({
            results: [
              { op_id: a.op_id, result: 'applied' },
              { op_id: b.op_id, result: 'duplicate' },
              {
                op_id: c.op_id,
                result: 'rejected',
                error: { code: 'WO_CLOSED', message: 'Closed.', details: {} },
                work_order: { id: WO, status: 'cancelled' },
              },
            ],
          })
        : undefined,
    );
    for (const o of [a, b, c]) await enqueueOp(o, NOW);
    startSync(ME);
    await settled();
    expect(calls(requests)).toEqual(['POST /api/v1/sync/push', 'GET /api/v1/sync/pull']);
    expect(pushed(requests)).toEqual([[a.op_id, b.op_id, c.op_id]]);
    const left = await listOutbox();
    expect(left.map((e) => e.op.op_id)).toEqual([c.op_id]);
    expect(left[0]?.rejected).toMatchObject({
      error: { code: 'WO_CLOSED' },
      work_order: { status: 'cancelled' },
    });
    // A rejected op is not pushed again.
    await sync();
    expect(pushed(requests)).toHaveLength(1);
  });

  test('more than 100 ops go in batches', async () => {
    const requests = server();
    for (let i = 0; i < 101; i += 1) await enqueueOp(op(), NOW);
    startSync(ME);
    await settled();
    expect(pushed(requests).map((batch) => batch.length)).toEqual([100, 1]);
    expect(await listOutbox()).toEqual([]);
  });

  test('a photo is uploaded before its op', async () => {
    const [note, photo] = [op(), op('attach_photo')];
    const requests = server();
    await enqueueOp(note, NOW);
    await enqueueOp(photo, NOW, {
      file_id: 'f1',
      blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
    });
    startSync(ME);
    await settled();
    expect(calls(requests)).toEqual([
      'PUT /api/v1/files/f1',
      'POST /api/v1/sync/push',
      'GET /api/v1/sync/pull',
    ]);
    expect(pushed(requests)).toEqual([[note.op_id, photo.op_id]]);
    expect(await getPhoto('f1')).toBeNull();
  });

  test('an upload that cannot be done now keeps the order: only earlier ops are pushed', async () => {
    const [before, photo, after] = [op(), op('attach_photo'), op()];
    let offline = true;
    const requests = server((req) =>
      req.method === 'PUT' && offline
        ? Promise.reject(new TypeError('Failed to fetch'))
        : undefined,
    );
    await enqueueOp(before, NOW);
    await enqueueOp(photo, NOW, { file_id: 'f1', blob: new Blob(['jpeg']) });
    await enqueueOp(after, NOW);
    startSync(ME);
    await settled();
    expect(pushed(requests)).toEqual([[before.op_id]]);
    expect((await listOutbox()).map((e) => e.op.op_id)).toEqual([photo.op_id, after.op_id]);
    expect(getSyncStatus().failures).toBe(1);
    expect(requests.some((r) => r.url === '/api/v1/sync/pull')).toBe(false);

    offline = false;
    await sync();
    expect(pushed(requests)).toEqual([[before.op_id], [photo.op_id, after.op_id]]);
    expect(await listOutbox()).toEqual([]);
    expect(getSyncStatus().failures).toBe(0);
  });

  test('a photo the server refuses for good is marked; the ops after it go on', async () => {
    const [photo, after, missing] = [op('attach_photo'), op(), op('attach_photo')];
    const requests = server((req) =>
      req.method === 'PUT' ? apiError(413, 'PAYLOAD_TOO_LARGE') : undefined,
    );
    await enqueueOp(photo, NOW, { file_id: 'f1', blob: new Blob(['jpeg']) });
    await enqueueOp(after, NOW);
    // Its op says it carries a photo, but the photo is gone from the device.
    await enqueueOp(missing, NOW, { file_id: 'f2', blob: new Blob(['jpeg']) });
    const db = await (await import('./db.ts')).offlineDb();
    await db.delete('photos', 'f2');
    startSync(ME);
    await settled();
    expect(pushed(requests)).toEqual([[after.op_id]]);
    const left = await listOutbox();
    expect(left.map((e) => [e.op.op_id, e.rejected?.error.code])).toEqual([
      [photo.op_id, 'PAYLOAD_TOO_LARGE'],
      [missing.op_id, 'VALIDATION_FAILED'],
    ]);
  });

  test('a push the server stopped part-way keeps the rest and retries', async () => {
    const [a, b] = [op(), op()];
    let stop = true;
    const requests = server((req) =>
      req.url === '/api/v1/sync/push' && stop
        ? json({ results: [{ op_id: a.op_id, result: 'applied' }] })
        : undefined,
    );
    await enqueueOp(a, NOW);
    await enqueueOp(b, NOW);
    startSync(ME);
    await settled();
    expect((await listOutbox()).map((e) => e.op.op_id)).toEqual([b.op_id]);
    expect(getSyncStatus().failures).toBe(1);
    stop = false;
    await sync();
    expect(pushed(requests)).toEqual([[a.op_id, b.op_id], [b.op_id]]);
  });
});

describe('retries', () => {
  test('failures wait 5 s, doubling to 5 minutes; success resets', async () => {
    let failing = true;
    server((req) =>
      req.url === '/api/v1/sync/pull' && failing ? apiError(503, 'INTERNAL_ERROR') : undefined,
    );
    const timeouts = vi.spyOn(globalThis, 'setTimeout');
    startSync(ME);
    await settled();
    const delays: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      const last = timeouts.mock.calls.filter(([, ms]) => (ms ?? 0) >= RETRY_FIRST_MS).at(-1);
      delays.push(Number(last?.[1]));
      await sync();
    }
    expect(delays).toEqual([
      5_000,
      10_000,
      20_000,
      40_000,
      80_000,
      160_000,
      RETRY_MAX_MS,
      RETRY_MAX_MS,
    ]);
    expect(getSyncStatus().retry_at).not.toBeNull();
    failing = false;
    await sync();
    expect(getSyncStatus()).toMatchObject({ failures: 0, retry_at: null });
  });

  test('the retry timer runs a cycle by itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let failing = true;
    const requests = server((req) =>
      req.url === '/api/v1/sync/pull' && failing ? apiError(500, 'INTERNAL_ERROR') : undefined,
    );
    startSync(ME);
    await settled();
    failing = false;
    await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS);
    await settled();
    expect(requests.filter((r) => r.url === '/api/v1/sync/pull')).toHaveLength(2);
    expect(getSyncStatus().failures).toBe(0);
  });

  test('back online: the wait is reset and a cycle runs at once', async () => {
    let failing = true;
    const requests = server(() =>
      failing ? Promise.reject(new TypeError('Failed to fetch')) : undefined,
    );
    startSync(ME);
    await settled();
    expect(getSyncStatus().failures).toBe(1);
    setOnline(false);
    expect(getSyncStatus().online).toBe(false);
    failing = false;
    setOnline(true);
    await settled();
    expect(getSyncStatus()).toMatchObject({ online: true, failures: 0, retry_at: null });
    expect(requests.filter((r) => r.url === '/api/v1/sync/pull')).toHaveLength(2);
  });

  test('every 5 minutes a cycle pulls the package', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const requests = server();
    startSync(ME);
    await settled();
    await vi.advanceTimersByTimeAsync(PULL_INTERVAL_MS);
    await settled();
    expect(requests.filter((r) => r.url === '/api/v1/sync/pull')).toHaveLength(2);
  });

  test('requests during a cycle run one more cycle after it', async () => {
    const requests = server();
    startSync(ME);
    requestSync();
    requestSync();
    await settled();
    await vi.waitFor(() =>
      expect(requests.filter((r) => r.url === '/api/v1/sync/pull')).toHaveLength(2),
    );
  });

  test('401 stops the engine until the next sign-in', async () => {
    const requests = server((req) =>
      req.url === '/api/v1/sync/pull' ? apiError(401, 'UNAUTHENTICATED') : undefined,
    );
    startSync(ME);
    await settled();
    expect(getSyncStatus()).toMatchObject({ signed_out: true, retry_at: null });
    await sync();
    expect(requests.filter((r) => r.url === '/api/v1/sync/pull')).toHaveLength(1);
  });
});

describe('whose changes', () => {
  test('another user’s unsent changes are never sent or pulled over with this session', async () => {
    const requests = server();
    await enqueueOp(op(), NOW);
    startSync('019a8c7e-0000-7000-8000-0000000000e2');
    await settled();
    expect(requests).toEqual([]);
    expect(getSyncStatus().foreign_outbox).toBe(true);
    expect(await listOutbox()).toHaveLength(1);
  });

  test('with nothing unsent, another user may pull their own package', async () => {
    const requests = server();
    startSync('019a8c7e-0000-7000-8000-0000000000e2');
    await settled();
    expect(requests.map((r) => r.url)).toEqual(['/api/v1/sync/pull']);
  });
});

describe('the session changed underneath', () => {
  test('a push names its user; refused under another session, the engine stops', async () => {
    const requests = server((req) =>
      req.url === '/api/v1/sync/push'
        ? apiError(403, 'FORBIDDEN', { reason: 'user_changed' })
        : undefined,
    );
    await enqueueOp(op(), NOW);
    startSync(ME);
    await settled();
    expect(requests[0]?.body).toMatchObject({ user_id: ME });
    expect(getSyncStatus()).toMatchObject({ signed_out: true, retry_at: null });
    expect(await listOutbox()).toHaveLength(1);
  });
});

describe('stopped mid-cycle', () => {
  test('a cycle stopped while a photo uploads sends nothing more', async () => {
    let release: () => void = () => undefined;
    const uploading = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests = server(async (req) => {
      if (req.method !== 'PUT') return undefined;
      await uploading;
      return json({}, 201);
    });
    await enqueueOp(op('attach_photo'), NOW, { file_id: 'f1', blob: new Blob(['jpeg']) });
    startSync(ME);
    await vi.waitFor(() => expect(requests.some((r) => r.method === 'PUT')).toBe(true));
    stopSync();
    release();
    await whenIdle();
    expect(requests.some((r) => r.url === '/api/v1/sync/push')).toBe(false);
    expect(await listOutbox()).toHaveLength(1);
  });
});

describe('stopped while a request fails', () => {
  test('a failure after the stop schedules no retry', async () => {
    let fail: () => void = () => undefined;
    const failing = new Promise<void>((resolve) => {
      fail = resolve;
    });
    const requests = server(async (req) => {
      if (req.url !== '/api/v1/sync/pull') return undefined;
      await failing;
      throw new TypeError('Failed to fetch');
    });
    startSync(ME);
    await vi.waitFor(() => expect(requests.some((r) => r.url === '/api/v1/sync/pull')).toBe(true));
    stopSync();
    fail();
    await vi.waitFor(() => expect(getSyncStatus().syncing).toBe(false));
    expect(getSyncStatus()).toMatchObject({ running: false, failures: 0, retry_at: null });
  });
});

describe('a photo first in the queue', () => {
  test('when it cannot be uploaded now, nothing is pushed and the cycle retries', async () => {
    const requests = server((req) =>
      req.method === 'PUT' ? Promise.reject(new TypeError('Failed to fetch')) : undefined,
    );
    await enqueueOp(op('attach_photo'), NOW, { file_id: 'f1', blob: new Blob(['jpeg']) });
    await enqueueOp(op(), NOW);
    startSync(ME);
    await settled();
    expect(pushed(requests)).toEqual([]);
    expect(getSyncStatus().failures).toBe(1);
    expect(await listOutbox()).toHaveLength(2);
  });
});
