// "Push on this device" on /notifications (PRD MOB-06, DECISIONS B-11, B-68): turn Web Push on
// or off for this browser and choose which event types to push. The in-app list always shows
// everything; on iPhone and iPad push needs ManQI on the home screen (iOS 16.4+).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type MessageKey, t } from '../../../shared/i18n/index.ts';
import {
  NOTIFICATION_KINDS,
  type NotificationKind,
} from '../../../shared/schemas/notifications.ts';
import type { PushSettings } from '../../../shared/schemas/push.ts';
import { Button } from '../../components/ui/button.tsx';
import { api } from '../../lib/api.ts';
import {
  currentSubscription,
  pushPermission,
  pushSupport,
  turnOffPush,
  turnOnPush,
} from '../../push/client.ts';
import { useSession } from '../../session.tsx';

const PUSH_KEY = ['push'] as const;

const KIND_LABEL: Record<NotificationKind, MessageKey> = {
  wo_assigned: 'push.kind.wo_assigned',
  wo_critical: 'push.kind.wo_critical',
  alert_fired: 'push.kind.alert_fired',
  request_submitted: 'push.kind.request_submitted',
  request_recategorized: 'push.kind.request_recategorized',
  low_stock: 'push.kind.low_stock',
  sync_rejected: 'push.kind.sync_rejected',
  backup_failed: 'push.kind.backup_failed',
};

type DeviceState = 'checking' | 'unsupported' | 'blocked' | 'off' | 'on' | 'error';

/** Whether this browser can push, and whether it is subscribed. */
function useDeviceState(): [DeviceState, (state: DeviceState) => void] {
  const [state, setState] = useState<DeviceState>('checking');
  useEffect(() => {
    if (pushSupport() === 'unsupported') {
      setState('unsupported');
      return;
    }
    if (pushPermission() === 'denied') {
      setState('blocked');
      return;
    }
    let cancelled = false;
    currentSubscription().then(
      (subscription) => {
        if (!cancelled) setState(subscription ? 'on' : 'off');
      },
      () => {
        if (!cancelled) setState('error');
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return [state, setState];
}

export function PushSettingsSection() {
  const { user } = useSession();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: PUSH_KEY, queryFn: () => api<PushSettings>('/push') });
  const [device, setDevice] = useDeviceState();

  const toggle = useMutation({
    mutationFn: async (on: boolean): Promise<DeviceState> => {
      if (!on) {
        await turnOffPush();
        return 'off';
      }
      const granted = await turnOnPush((settings.data as PushSettings).public_key, user.id);
      return granted ? 'on' : pushPermission() === 'denied' ? 'blocked' : 'off';
    },
    onSuccess: setDevice,
  });
  const mutes = useMutation({
    mutationFn: (muted_kinds: NotificationKind[]) =>
      api<PushSettings>('/push/mutes', { method: 'PUT', body: { muted_kinds } }),
    onSuccess: (data) => queryClient.setQueryData(PUSH_KEY, data),
  });

  if (settings.isPending) return null;
  if (settings.isError) {
    return (
      <p role="alert" className="mt-8 text-destructive">
        {t('common.load_error')}
      </p>
    );
  }
  const { enabled, muted_kinds } = settings.data;

  return (
    <section aria-labelledby="push-title" className="mt-10 border-t pt-6">
      <h2 id="push-title" className="text-lg font-semibold">
        {t('push.title')}
      </h2>
      {!enabled ? (
        <p className="mt-2 text-sm text-muted-foreground">{t('push.server_off')}</p>
      ) : (
        <>
          <p className="mt-2 text-sm" aria-live="polite">
            {t(`push.state.${device}`)}
          </p>
          {(device === 'off' || device === 'on') && (
            <Button
              type="button"
              variant="outline"
              className="mt-3"
              disabled={toggle.isPending}
              onClick={() => toggle.mutate(device === 'off')}
            >
              {device === 'off' ? t('push.turn_on') : t('push.turn_off')}
            </Button>
          )}
          {toggle.isError && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {t('push.error')}
            </p>
          )}
          <p className="mt-3 text-sm text-muted-foreground">{t('push.ios_note')}</p>

          <fieldset className="mt-4 grid gap-2">
            <legend className="font-medium">{t('push.kinds')}</legend>
            {NOTIFICATION_KINDS.map((kind) => {
              const on = !muted_kinds.includes(kind);
              return (
                <label key={kind} className="flex min-h-11 items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="size-5"
                    checked={on}
                    disabled={mutes.isPending}
                    onChange={() =>
                      mutes.mutate(
                        on ? [...muted_kinds, kind] : muted_kinds.filter((k) => k !== kind),
                      )
                    }
                  />
                  {t(KIND_LABEL[kind])}
                </label>
              );
            })}
          </fieldset>
          {mutes.isError && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {t('common.error.generic')}
            </p>
          )}
        </>
      )}
    </section>
  );
}
