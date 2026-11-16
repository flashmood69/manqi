// Create or edit a part of the global catalog (DECISIONS B-62). The code is fixed once created;
// the unit is an active `unit` lookup (B-61).

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { Part } from '../../../shared/schemas/inventory.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Input, Label } from '../../components/ui/input.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { SELECT_CLASS } from '../assets/common.tsx';
import { PARTS_KEY, partsError, useUnits } from './common.tsx';

export function PartFormDialog({
  part,
  onClose,
  onSaved,
}: {
  part: Part | null;
  onClose: () => void;
  onSaved?: (part: Part) => void;
}) {
  const queryClient = useQueryClient();
  const units = useUnits();
  const [opId] = useState(newId);
  const [form, setForm] = useState({
    code: part?.code ?? '',
    name: part?.name ?? '',
    unit_id: part?.unit_id ?? '',
  });
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      if (part) {
        const body: Record<string, unknown> = { version: part.version };
        if (form.name !== part.name) body.name = form.name;
        if (form.unit_id !== part.unit_id) body.unit_id = form.unit_id;
        return api<Part>(`/parts/${part.id}`, { method: 'PATCH', body });
      }
      return api<Part>('/parts', { method: 'POST', body: { op_id: opId, ...form } });
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: PARTS_KEY });
      onSaved?.(saved);
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: PARTS_KEY });
      }
      setError(partsError(err));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (part && form.name === part.name && form.unit_id === part.unit_id) {
      onClose();
      return;
    }
    save.mutate();
  }

  // Active units, plus the part's current one even if it was archived since.
  const choices = (units.data?.items ?? []).filter((u) => !u.archived_at || u.id === part?.unit_id);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogTitle>{part ? `${part.code} — ${part.name}` : t('parts.new_title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('parts.body')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-2">
            <Label htmlFor="part-code">{t('parts.code')}</Label>
            <Input
              id="part-code"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              disabled={part !== null}
              aria-describedby="part-code-hint"
              autoCapitalize="characters"
              required
            />
            <p id="part-code-hint" className="text-sm text-muted-foreground">
              {t('parts.code_hint')}
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="part-name">{t('parts.name')}</Label>
            <Input
              id="part-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="part-unit">{t('parts.unit')}</Label>
            <select
              id="part-unit"
              className={SELECT_CLASS}
              value={form.unit_id}
              onChange={(e) => setForm({ ...form, unit_id: e.target.value })}
              required
            >
              <option value="">{t('parts.choose_unit')}</option>
              {choices.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.label} ({u.code})
                </option>
              ))}
            </select>
            {units.data && choices.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('parts.no_units')}</p>
            )}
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
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
