// /notifications (DECISIONS B-11, B-67): the user's notifications, newest first, unread first
// selected. Opening one marks it read and goes to its record; "Mark all as read" marks the
// unread ones that exist now.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import type { Notification, NotificationList } from '../../../shared/schemas/notifications.ts';
import { Button } from '../../components/ui/button.tsx';
import { api } from '../../lib/api.ts';
import { formatInstant } from '../../lib/format.ts';
import { cn } from '../../lib/utils.ts';
import { NOTIFICATIONS_KEY, notificationPath, notificationText } from './common.tsx';
import { PushSettingsSection } from './PushSettings.tsx';

const PAGE = 50;

/** The browser's own zone, for notifications of no site. */
function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function NotificationsPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [unreadOnly, setUnreadOnly] = useState(true);
  const [limit, setLimit] = useState(PAGE);
  const path = `/notifications?unread=${unreadOnly}&limit=${limit}`;
  const list = useQuery({
    queryKey: [...NOTIFICATIONS_KEY, path],
    queryFn: () => api<NotificationList>(path),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
  const markAll = useMutation({
    mutationFn: () =>
      api<{ marked: number }>('/notifications/read-all', { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const open = useMutation({
    mutationFn: async (n: Notification) => {
      if (n.read_at === null) {
        await api(`/notifications/${n.id}/read`, { method: 'POST', body: {} });
      }
      return n;
    },
    onSuccess: (n) => {
      void refresh();
      navigate(notificationPath(n));
    },
  });

  const items = list.data?.items ?? [];
  const unread = list.data?.unread ?? 0;

  return (
    <section className="mx-auto max-w-3xl p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">{t('notifications.title')}</h1>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <fieldset className="flex gap-1" aria-label={t('notifications.show')}>
          {[true, false].map((only) => (
            <Button
              key={String(only)}
              type="button"
              variant={unreadOnly === only ? 'default' : 'outline'}
              aria-pressed={unreadOnly === only}
              onClick={() => {
                setUnreadOnly(only);
                setLimit(PAGE);
              }}
            >
              {only ? t('notifications.unread') : t('notifications.all')}
            </Button>
          ))}
        </fieldset>
        <Button
          type="button"
          variant="outline"
          className="ml-auto"
          disabled={unread === 0 || markAll.isPending}
          onClick={() => markAll.mutate()}
        >
          {t('notifications.mark_all_read')}
        </Button>
      </div>
      {(markAll.isError || open.isError) && (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.error.generic')}
        </p>
      )}

      {list.isPending ? (
        <p className="mt-4 text-muted-foreground">{t('common.loading')}</p>
      ) : list.isError ? (
        <p role="alert" className="mt-4 text-destructive">
          {t('common.load_error')}
        </p>
      ) : items.length === 0 ? (
        <p className="mt-4 text-muted-foreground">
          {unreadOnly ? t('notifications.empty_unread') : t('notifications.empty')}
        </p>
      ) : (
        <ul className="mt-4 grid gap-2">
          {items.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                onClick={() => open.mutate(n)}
                disabled={open.isPending}
                className={cn(
                  'block min-h-11 w-full rounded-lg border p-4 text-left hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
                  n.read_at === null && 'border-primary/40 bg-primary/5',
                )}
              >
                <span className="flex items-start gap-2">
                  {n.read_at === null && (
                    <span className="mt-2 size-2 shrink-0 rounded-full bg-primary" aria-hidden />
                  )}
                  <span className={cn('block', n.read_at === null && 'font-medium')}>
                    {n.read_at === null && (
                      <span className="sr-only">{t('notifications.unread_marker')} </span>
                    )}
                    {notificationText(n)}
                  </span>
                </span>
                <span className="mt-1 block text-sm text-muted-foreground">
                  {formatInstant(n.created_at, n.site_time_zone ?? localZone())}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {list.data && items.length < list.data.total && (
        <Button
          type="button"
          variant="outline"
          className="mt-4"
          onClick={() => setLimit(limit + PAGE)}
        >
          {t('notifications.show_more')}
        </Button>
      )}
      <PushSettingsSection />
    </section>
  );
}
