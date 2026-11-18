import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { LIVE_EVENT_TYPES } from '../../shared/schemas/events.ts';
import { BATCH_MS, connectLiveEvents, INVALIDATES } from './live-events.ts';

const ID = '019a8c7e-0000-7000-8000-0000000000e1';
const SITE = '019a8c7e-0000-7000-8000-00000000000a';

class FakeEventSource {
  static last: FakeEventSource | undefined;
  readonly url: string;
  closed = false;
  onmessage: ((message: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.last = this;
  }
  close() {
    this.closed = true;
  }
  emit(data: unknown) {
    this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) });
  }
}

function source(): FakeEventSource {
  return FakeEventSource.last as FakeEventSource;
}

let client: QueryClient;
let invalidate: MockInstance<QueryClient['invalidateQueries']>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', FakeEventSource);
  client = new QueryClient();
  invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('every event type invalidates something', () => {
  for (const type of LIVE_EVENT_TYPES) {
    if (type !== 'resync') expect(INVALIDATES[type].length, type).toBeGreaterThan(0);
  }
});

test('events are batched; each affected key prefix is invalidated once', () => {
  const stop = connectLiveEvents(client);
  expect(source().url).toBe('/api/v1/events');
  for (let i = 0; i < 1000; i += 1) {
    source().emit({ type: 'part_stock.changed', id: ID, site_id: SITE });
  }
  source().emit({ type: 'work_order.changed', id: ID, site_id: SITE });
  expect(invalidate).not.toHaveBeenCalled();
  vi.advanceTimersByTime(BATCH_MS);
  expect(invalidate.mock.calls.map(([filters]) => filters)).toEqual([
    { queryKey: ['parts'] },
    { queryKey: ['work-orders'] },
    { queryKey: ['assets'] },
    { queryKey: ['pm'] },
    { queryKey: ['dashboard'] },
    { queryKey: ['reports'] },
    { queryKey: ['offline'] },
  ]);
  stop();
  expect(source().closed).toBe(true);
});

test('malformed and unknown events are ignored', () => {
  connectLiveEvents(client);
  source().emit('{not json');
  source().emit({ type: 'setting.changed', id: ID, site_id: null });
  vi.advanceTimersByTime(BATCH_MS);
  expect(invalidate).not.toHaveBeenCalled();
});

test('resync, and a stream back after an error, refetch everything', () => {
  connectLiveEvents(client);
  source().emit({ type: 'resync', id: null, site_id: null });
  vi.advanceTimersByTime(BATCH_MS);
  expect(invalidate).toHaveBeenCalledExactlyOnceWith();

  invalidate.mockClear();
  source().onopen?.(); // the first open is not a reconnect
  vi.advanceTimersByTime(BATCH_MS);
  expect(invalidate).not.toHaveBeenCalled();
  source().onerror?.();
  source().onopen?.();
  vi.advanceTimersByTime(BATCH_MS);
  expect(invalidate).toHaveBeenCalledExactlyOnceWith();
});

test('stopping cancels a pending refetch', () => {
  const stop = connectLiveEvents(client);
  source().emit({ type: 'lookup.changed', id: ID, site_id: null });
  stop();
  vi.advanceTimersByTime(BATCH_MS);
  expect(invalidate).not.toHaveBeenCalled();
});

test('without EventSource nothing connects', () => {
  vi.stubGlobal('EventSource', undefined);
  FakeEventSource.last = undefined;
  const stop = connectLiveEvents(client);
  expect(FakeEventSource.last).toBeUndefined();
  stop();
});
