// The device-hygiene screens of ARCHITECTURE §10 (DECISIONS B-86): signing out with changes not
// sent yet, and another user's unsent changes found when a session starts.

import { t } from '../../../shared/i18n/index.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { syncNow } from '../../offline/engine.ts';
import { useOutbox } from '../../offline/useOutbox.ts';
import { useSyncStatus } from '../../offline/useWorkPackage.ts';

/** Sign out with unsent changes: send them now, keep working, or remove them and sign out. */
export function SignOutDialog({
  onCancel,
  onConfirm,
  busy,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  busy: boolean;
}) {
  const outbox = useOutbox();
  const status = useSyncStatus();
  const summary = outbox.data?.summary;
  const unsent = summary ? summary.count + summary.rejected : 0;
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogTitle>{t('session.sign_out_title')}</DialogTitle>
        {summary && unsent > 0 ? (
          <>
            <DialogDescription>{t('session.sign_out_wipe')}</DialogDescription>
            <ul className="grid gap-1 text-sm font-medium">
              {summary.count > 0 && (
                <li>{t('session.sign_out_unsent', { count: summary.count })}</li>
              )}
              {summary.rejected > 0 && (
                <li>{t('session.sign_out_attention', { count: summary.rejected })}</li>
              )}
            </ul>
          </>
        ) : (
          <DialogDescription>{t('session.sign_out_all_sent')}</DialogDescription>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {summary && summary.count > 0 && (
            <Button
              variant="outline"
              disabled={!status.online || status.syncing}
              onClick={() => syncNow()}
            >
              {status.syncing ? t('sync.status.syncing') : t('sync.now')}
            </Button>
          )}
          <Button variant="outline" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={unsent > 0 ? 'destructive' : 'default'}
            disabled={busy}
            onClick={onConfirm}
          >
            {unsent > 0 ? t('session.sign_out_confirm') : t('session.sign_out')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Another user's unsent changes are on this device: they are never sent with this session.
 * Remove them, or sign out so that their owner can sign in and send them.
 */
export function DeviceOwnerScreen({
  ownerName,
  unsent,
  busy,
  onRemove,
  onSignOut,
}: {
  ownerName: string;
  unsent: number;
  busy: boolean;
  onRemove: () => void;
  onSignOut: () => void;
}) {
  return (
    <section className="mx-auto max-w-xl p-6" aria-labelledby="device-owner">
      <h1 id="device-owner" className="text-xl font-semibold">
        {t('device.title')}
      </h1>
      <p className="mt-3">{t('device.text', { count: unsent, name: ownerName })}</p>
      <p className="mt-2">{t('device.choice', { name: ownerName })}</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Button className="h-12" variant="destructive" disabled={busy} onClick={onRemove}>
          {t('device.remove')}
        </Button>
        <Button className="h-12" variant="outline" disabled={busy} onClick={onSignOut}>
          {t('device.sign_out')}
        </Button>
      </div>
    </section>
  );
}
