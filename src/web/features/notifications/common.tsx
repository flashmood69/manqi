// In-app notifications (DECISIONS B-11, B-67): the bell with its unread badge, and the message
// text and target page (shared with the server's Web Push). The list refreshes by itself on
// `notification.changed` events (lib/live-events.ts).

import { useQuery } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { Link } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import type { NotificationList } from '../../../shared/schemas/notifications.ts';
import { api } from '../../lib/api.ts';
import { cn } from '../../lib/utils.ts';

export const NOTIFICATIONS_KEY = ['notifications'] as const;

export { notificationPath, notificationText } from '../../../shared/notification-text.ts';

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
