// In-app notifications (DECISIONS B-11, B-67): message text, the page a notification opens and
// the bell with its unread badge. The list refreshes by itself on `notification.changed`
// events (lib/live-events.ts).

import { useQuery } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { Link } from 'react-router';
import { type MessageKey, t } from '../../../shared/i18n/index.ts';
import type {
  Notification,
  NotificationKind,
  NotificationList,
} from '../../../shared/schemas/notifications.ts';
import { api } from '../../lib/api.ts';
import { cn } from '../../lib/utils.ts';

export const NOTIFICATIONS_KEY = ['notifications'] as const;

const MESSAGE: Record<NotificationKind, MessageKey> = {
  wo_assigned: 'notification.wo_assigned',
  wo_critical: 'notification.wo_critical',
  alert_fired: 'notification.alert_fired',
  request_submitted: 'notification.request_submitted',
  request_recategorized: 'notification.request_recategorized',
  low_stock: 'notification.low_stock',
  sync_rejected: 'notification.sync_rejected',
};

export function notificationText(n: Pick<Notification, 'kind' | 'params'>): string {
  return t(MESSAGE[n.kind], n.params);
}

/** The page of the record a notification is about. */
export function notificationPath(n: Pick<Notification, 'entity_type' | 'entity_id'>): string {
  switch (n.entity_type) {
    case 'work_order':
      return `/work-orders/${n.entity_id}`;
    case 'work_request':
      return `/requests/${n.entity_id}`;
    case 'part':
      return `/parts/${n.entity_id}`;
    case 'alert':
      // The alert log comes with M13.
      return '/alerts';
  }
}

/** The bell: a link to /notifications with the number of unread notifications. */
export function NotificationBell({ className }: { className?: string }) {
  const unread = useQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'unread-count'],
    queryFn: () => api<NotificationList>('/notifications?unread=true&limit=1'),
    select: (list) => list.unread,
  });
  const count = unread.data ?? 0;
  return (
    <Link
      to="/notifications"
      aria-label={count > 0 ? t('notifications.bell_unread', { count }) : t('notifications.bell')}
      className={cn(
        'relative flex size-11 items-center justify-center rounded-md hover:bg-accent',
        className,
      )}
    >
      <Bell className="size-5" aria-hidden />
      {count > 0 && (
        <span
          aria-hidden
          className="absolute top-1 right-1 min-w-5 rounded-full bg-destructive px-1 text-center text-xs leading-5 font-medium text-white"
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  );
}
