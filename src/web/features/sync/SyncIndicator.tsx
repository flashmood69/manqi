// The sync indicator next to the notification bell (ARCHITECTURE §10, DECISIONS B-85): shown to
// users who may work offline; it opens /sync. The icon and badge say whether everything is
// saved, changes are waiting or being sent, the device is offline, or changes need attention.

import { AlertTriangle, Cloud, CloudOff, RefreshCw } from 'lucide-react';
import { Link } from 'react-router';
import { t } from '../../../shared/i18n/index.ts';
import { cn } from '../../lib/utils.ts';
import { indicatorState } from '../../offline/indicator.ts';
import { useOutbox } from '../../offline/useOutbox.ts';
import { useSyncStatus } from '../../offline/useWorkPackage.ts';

const ICON = {
  attention: AlertTriangle,
  offline: CloudOff,
  syncing: RefreshCw,
  waiting: Cloud,
  synced: Cloud,
} as const;

export function SyncIndicator({ className }: { className?: string }) {
  const status = useSyncStatus();
  const outbox = useOutbox(status.running);
  if (!status.running || !outbox.data) return null;
  const state = indicatorState(status, outbox.data.summary);
  const Icon = ICON[state.kind];
  const label =
    state.kind === 'attention'
      ? t('sync.indicator.attention', { count: state.count })
      : state.kind === 'offline'
        ? state.count > 0
          ? `${t('sync.indicator.offline')} · ${t('sync.indicator.waiting', { count: state.count })}`
          : t('sync.indicator.offline')
        : state.kind === 'synced'
          ? t('sync.indicator.synced')
          : state.kind === 'syncing'
            ? t('sync.indicator.syncing')
            : t('sync.indicator.waiting', { count: state.count });
  return (
    <Link
      to="/sync"
      aria-label={label}
      title={label}
      data-state={state.kind}
      className={cn(
        'relative flex size-11 items-center justify-center rounded-md hover:bg-accent',
        state.warning && 'text-amber-700 dark:text-amber-400',
        state.kind === 'attention' && 'text-destructive',
        className,
      )}
    >
      <Icon className="size-5" aria-hidden />
      {state.count > 0 && (
        <span
          aria-hidden
          className={cn(
            'absolute top-1 right-1 min-w-5 rounded-full px-1 text-center text-xs leading-5 font-medium text-white',
            state.kind === 'attention' ? 'bg-destructive' : 'bg-zinc-700',
          )}
        >
          {state.count > 99 ? '99+' : state.count}
        </span>
      )}
    </Link>
  );
}
