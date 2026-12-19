// What a notification says and which page it opens (DECISIONS B-67, B-68). Shared, because the
// browser shows it in the list and the server puts the same text into Web Push messages.

import { type MessageKey, t } from './i18n/index.ts';
import type { Notification, NotificationKind } from './schemas/notifications.ts';

const MESSAGE: Record<NotificationKind, MessageKey> = {
  wo_assigned: 'notification.wo_assigned',
  wo_critical: 'notification.wo_critical',
  alert_fired: 'notification.alert_fired',
  request_submitted: 'notification.request_submitted',
  request_recategorized: 'notification.request_recategorized',
  low_stock: 'notification.low_stock',
  sync_rejected: 'notification.sync_rejected',
  backup_failed: 'notification.backup_failed',
};

export function notificationText(n: Pick<Notification, 'kind' | 'params'>): string {
  return t(MESSAGE[n.kind], n.params);
}

/** The page of the record a notification is about (a path of the SPA). */
export function notificationPath(n: Pick<Notification, 'entity_type' | 'entity_id'>): string {
  switch (n.entity_type) {
    case 'work_order':
      return `/work-orders/${n.entity_id}`;
    case 'work_request':
      return `/requests/${n.entity_id}`;
    case 'part':
      return `/parts/${n.entity_id}`;
    case 'alert':
      // The alert log (B-98); an alert has no page of its own.
      return '/alerts';
    case 'backup':
      // The System page, whose Backups section shows the last run (B-100 point 7).
      return '/admin/system';
  }
}
