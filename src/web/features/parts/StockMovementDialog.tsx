// Receive or adjust a part's stock in one site (PRD INV-02; DECISIONS B-15, B-63): Admins and
// Managers of the site. An adjustment adds or removes a quantity and needs a reason. The
// op_id is kept until the movement is saved, so pressing Save again after a lost answer
// cannot count it twice.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { PartDetail, StockMovementResult } from '../../../shared/schemas/inventory.ts';
import type { Site } from '../../../shared/schemas/sites.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { api } from '../../lib/api.ts';
import { SELECT_CLASS } from '../assets/common.tsx';
import { PARTS_KEY, parseQuantity, partsError } from './common.tsx';

export function StockMovementDialog({
  part,
  site,
  kind,
  onClose,
}: {
  part: PartDetail;
  site: Site;
  kind: 'receive' | 'adjust';
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [opId] = useState(newId);
  const [quantity, setQuantity] = useState('');
  const [direction, setDirection] = useState<'add' | 'remove'>('remove');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const value = parseQuantity(quantity);
  const valid = value !== null && (kind === 'receive' || reason.trim() !== '');

  const save = useMutation({
    mutationFn: () =>
      api<StockMovementResult>(`/parts/${part.id}/movements`, {
        method: 'POST',
        body:
          kind === 'receive'
            ? { op_id: opId, site_id: site.id, movement_type: 'receive', quantity: value }
            : {
                op_id: opId,
                site_id: site.id,
                movement_type: 'adjust',
                quantity: direction === 'add' ? value : -(value as number),
                reason: reason.trim(),
              },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PARTS_KEY });
      onClose();
    },
    onError: (err) => setError(partsError(err)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (valid) save.mutate();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogTitle>
          {kind === 'receive'
            ? t('parts.receive_title', { site: site.code })
            : t('parts.adjust_title', { site: site.code })}
        </DialogTitle>
        <DialogDescription>
          {part.code} — {part.name}
        </DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          {kind === 'adjust' && (
            <div className="grid gap-2">
              <Label htmlFor="movement-direction">{t('parts.adjust_direction')}</Label>
              <select
                id="movement-direction"
                className={SELECT_CLASS}
                value={direction}
                onChange={(e) => setDirection(e.target.value as 'add' | 'remove')}
              >
                <option value="remove">{t('parts.adjust_remove')}</option>
                <option value="add">{t('parts.adjust_add')}</option>
              </select>
            </div>
          )}
          <div className="grid gap-2">
            <Label htmlFor="movement-quantity">
              {t('parts.quantity_in', { unit: part.unit_code })}
            </Label>
            <Input
              id="movement-quantity"
              type="number"
              inputMode="decimal"
              min={0}
              step={0.001}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="max-w-48"
            />
          </div>
          {kind === 'adjust' && (
            <div className="grid gap-2">
              <Label htmlFor="movement-reason">{t('parts.reason')}</Label>
              <Input
                id="movement-reason"
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!valid || save.isPending}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
