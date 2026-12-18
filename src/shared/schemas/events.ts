// Real-time invalidation events of `GET /api/v1/events` (ARCHITECTURE §13, DECISIONS A-10,
// B-66). An event only says that a record changed; clients refetch what they show. `resync`
// means events may have been lost (the server's database listener reconnected): refetch all.

import { z } from 'zod';

/** Entity types (`audit_events.entity_type`) that are sent to browsers. */
export const LIVE_ENTITIES = [
  'work_order',
  'work_request',
  'asset',
  'asset_type',
  'lookup',
  'site',
  'pm_schedule',
  'pm_template',
  'part',
  'part_stock',
  'stock_movement',
  'sensor',
  'rule',
  'alert',
  'user',
  'api_key',
  // Sent only to the notification's recipient (B-67).
  'notification',
] as const;
export type LiveEntity = (typeof LIVE_ENTITIES)[number];

export const LIVE_EVENT_TYPES = [
  'work_order.changed',
  'work_request.changed',
  'asset.changed',
  'asset_type.changed',
  'lookup.changed',
  'site.changed',
  'pm_schedule.changed',
  'pm_template.changed',
  'part.changed',
  'part_stock.changed',
  'stock_movement.changed',
  'sensor.changed',
  'rule.changed',
  'alert.changed',
  'user.changed',
  'api_key.changed',
  'notification.changed',
  'resync',
] as const satisfies readonly (`${LiveEntity}.changed` | 'resync')[];
export type LiveEventType = (typeof LIVE_EVENT_TYPES)[number];

export const liveEventSchema = z.object({
  type: z.enum(LIVE_EVENT_TYPES),
  /** The changed record; null for `resync`. */
  id: z.uuid().nullable(),
  /** Its site; null for records of no site and for `resync`. */
  site_id: z.uuid().nullable(),
});
export type LiveEvent = z.infer<typeof liveEventSchema>;
