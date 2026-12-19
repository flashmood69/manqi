// In-app notifications (ARCHITECTURE §13, DECISIONS B-11, B-67). A notification stores what
// happened (`kind`), the record it is about and the values of its message (`params`); the
// browser renders the text with t('notification.<kind>', params), so it stays translatable.

import { z } from 'zod';

/** One kind per event of B-11. */
export const NOTIFICATION_KINDS = [
  'wo_assigned',
  'wo_critical',
  'alert_fired',
  'request_submitted',
  'request_recategorized',
  'low_stock',
  'sync_rejected',
  // A backup failed or was skipped; to every active Admin (B-100 point 6).
  'backup_failed',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Records a notification can open. A `backup` is one backup run (its id is the run's). */
export const NOTIFICATION_ENTITIES = [
  'work_order',
  'work_request',
  'part',
  'alert',
  'backup',
] as const;
export type NotificationEntity = (typeof NOTIFICATION_ENTITIES)[number];

/** Values filled into the message, e.g. `{ number: 'WO-000123', title: 'Pump leaking' }`. */
export type NotificationParams = Record<string, string | number>;

export type Notification = {
  id: string;
  kind: NotificationKind;
  site_id: string | null;
  /** The site's time zone, to show `created_at` in (null for notifications of no site). */
  site_time_zone: string | null;
  entity_type: NotificationEntity;
  entity_id: string;
  params: NotificationParams;
  created_at: string;
  read_at: string | null;
};

/** `GET /notifications`: newest first; `unread` counts all unread ones (the bell's badge). */
export type NotificationList = { items: Notification[]; total: number; unread: number };

export const notificationListQuerySchema = z.object({
  /** `true`: unread only. */
  unread: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>;
