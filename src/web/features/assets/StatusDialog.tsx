// Change an asset's status with an optional note (AST-03, B-34).

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { ASSET_STATUSES, type Asset, type AssetStatus } from '../../../shared/schemas/assets.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Label } from '../../components/ui/input.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { ASSETS_KEY, STATUS_LABEL } from './common.tsx';

export function StatusDialog({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AssetStatus>(asset.status);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      api<Asset>(`/assets/${asset.id}/status`, {
        method: 'POST',
        body: { version: asset.version, status, note },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
      }
      setError(saveErrorMessage(err, t('common.error.generic')));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    save.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{t('assets.status_title', { code: asset.code })}</DialogTitle>
        <DialogDescription>{t('assets.status_description')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-sm font-medium">{t('assets.status')}</legend>
            {ASSET_STATUSES.map((s) => (
              <label key={s} className="flex min-h-11 items-center gap-3 text-sm">
                <input
                  type="radio"
                  name="asset-status"
                  value={s}
                  checked={status === s}
                  onChange={() => setStatus(s)}
                  className="size-4"
                />
                {t(STATUS_LABEL[s])}
              </label>
            ))}
          </fieldset>
          <div className="grid gap-2">
            <Label htmlFor="asset-status-note">{t('assets.status_note')}</Label>
            <textarea
              id="asset-status-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
              rows={3}
              className="rounded-md border bg-background px-3 py-2 text-base md:text-sm"
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={save.isPending || status === asset.status}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
