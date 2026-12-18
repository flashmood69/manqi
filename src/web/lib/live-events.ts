// Real-time invalidation in the browser (ARCHITECTURE §13, DECISIONS A-10, B-66): one
// EventSource per tab on GET /api/v1/events. Each event marks the cached queries it may affect
// as stale; TanStack Query refetches those on screen. Events are collected for a moment, so a
// CSV import of thousands of rows causes one refetch, not thousands. After `resync`, or when the
// stream comes back after an error, every query is refetched: events may have been lost.

import { type QueryClient, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { type LiveEventType, liveEventSchema } from '../../shared/schemas/events.ts';
import { requestSync } from '../offline/engine.ts';

/**
 * Query-key prefixes per event (the first element of the features' keys, e.g. `WO_KEY`).
 * A change may show up on other screens too: a work order in the asset history and PM
 * compliance; an asset's part links in the parts screens; a site's request routes.
 */
export const INVALIDATES: Record<Exclude<LiveEventType, 'resync'>, readonly QueryKey[]> = {
  'work_order.changed': [['work-orders'], ['assets'], ['pm'], ['dashboard'], ['reports']],
  'work_request.changed': [['work-requests']],
  'asset.changed': [['assets'], ['parts'], ['dashboard'], ['reports']],
  'asset_type.changed': [['asset-types']],
  'lookup.changed': [['lookups']],
  'site.changed': [['sites'], ['request-routes']],
  'pm_schedule.changed': [['pm']],
  'pm_template.changed': [['pm-templates']],
  'part.changed': [['parts']],
  'part_stock.changed': [['parts']],
  'stock_movement.changed': [['parts']],
  // Archiving a sensor resets its rules (B-97).
  'sensor.changed': [['sensors'], ['rules']],
  'rule.changed': [['rules']],
  // An alert fires or clears with a rule's state change, which sends no rule event (B-96);
  // the work-order page lists its alerts.
  'alert.changed': [['alerts'], ['dashboard'], ['rules'], ['work-orders']],
  'user.changed': [['users']],
  'api_key.changed': [['api-keys']],
  'notification.changed': [['notifications']],
};

/** How long events are collected before the stale queries are refetched. */
export const BATCH_MS = 300;

export function connectLiveEvents(queryClient: QueryClient): () => void {
  // Not in every environment (component tests run in jsdom); screens still refetch on use.
  if (typeof EventSource === 'undefined') return () => {};
  const source = new EventSource('/api/v1/events');
  const pending = new Map<string, QueryKey>();
  let everything = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lost = false;

  function flush(): void {
    timer = undefined;
    if (everything) void queryClient.invalidateQueries();
    else for (const queryKey of pending.values()) void queryClient.invalidateQueries({ queryKey });
    pending.clear();
    everything = false;
  }

  function later(): void {
    timer ??= setTimeout(flush, BATCH_MS);
  }

  source.onmessage = (message: MessageEvent<string>) => {
    let data: unknown;
    try {
      data = JSON.parse(message.data);
    } catch {
      return;
    }
    const parsed = liveEventSchema.safeParse(data);
    if (!parsed.success) return;
    const { type } = parsed.data;
    if (type === 'resync') everything = true;
    else for (const key of INVALIDATES[type]) pending.set(JSON.stringify(key), key);
    // The technician's work package follows work orders (ARCHITECTURE §10, B-83).
    if (type === 'resync' || type === 'work_order.changed') requestSync();
    later();
  };
  // The browser reconnects by itself (after the server's `retry` delay) unless the server
  // refused the stream, e.g. after sign-out.
  source.onerror = () => {
    lost = true;
  };
  source.onopen = () => {
    if (!lost) return;
    lost = false;
    everything = true;
    requestSync();
    later();
  };

  return () => {
    source.close();
    clearTimeout(timer);
  };
}

/** Keeps the cached data of a signed-in tab up to date while it is mounted. */
export function useLiveEvents(): void {
  const queryClient = useQueryClient();
  useEffect(() => connectLiveEvents(queryClient), [queryClient]);
}
