// Download the A4 label sheet for the asset list's filters or for one asset (DECISIONS B-36).
// The PDF is fetched here (not by a plain link) so a refused request shows a message instead of
// saving an error as a file.

import { type FormEvent, useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { LABELS_PER_SHEET, MAX_LABELS } from '../../../shared/schemas/assets.ts';
import { Button } from '../../components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog.tsx';
import { Input, Label } from '../../components/ui/input.tsx';

/** Saves `blob` as `fileName` through a temporary link. */
function saveFile(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** The file name the server chose (Content-Disposition), or a fallback. */
function fileNameOf(res: Response): string {
  const match = res.headers.get('content-disposition')?.match(/filename="([^"]+)"/);
  return match?.[1] ?? 'asset-labels.pdf';
}

export function PrintLabelsDialog({
  filters,
  count,
  onClose,
}: {
  /** Label query without `start`: the list filters, or `id=<asset id>`. */
  filters: URLSearchParams;
  /** Assets that will be printed. */
  count: number;
  onClose: () => void;
}) {
  const [start, setStart] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const position = Number(start);
  const validStart = Number.isInteger(position) && position >= 1 && position <= LABELS_PER_SHEET;
  const tooMany = count > MAX_LABELS;
  const sheets = validStart ? Math.ceil((position - 1 + count) / LABELS_PER_SHEET) : 0;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const query = new URLSearchParams(filters);
      query.set('start', String(position));
      const res = await fetch(`/api/v1/assets/labels.pdf?${query}`);
      if (!res.ok) {
        setError(t('labels.failed'));
        return;
      }
      saveFile(await res.blob(), fileNameOf(res));
      onClose();
    } catch {
      setError(t('common.error.network'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{t('labels.dialog_title')}</DialogTitle>
        <DialogDescription>{t('labels.dialog_description')}</DialogDescription>
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <p>{t('labels.count', { count })}</p>
          <div className="grid gap-2">
            <Label htmlFor="labels-start">{t('labels.start')}</Label>
            <Input
              id="labels-start"
              type="number"
              min={1}
              max={LABELS_PER_SHEET}
              step={1}
              inputMode="numeric"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              aria-invalid={validStart ? undefined : true}
              aria-describedby="labels-start-hint"
              className="h-11 max-w-32"
            />
            <p id="labels-start-hint" className="text-sm text-muted-foreground">
              {t('labels.start_hint')}
            </p>
          </div>
          {validStart && !tooMany && count > 0 && (
            <p className="text-sm text-muted-foreground">{t('labels.sheets', { count: sheets })}</p>
          )}
          {tooMany && (
            <p role="alert" className="text-sm text-destructive">
              {t('labels.too_many', { max: MAX_LABELS })}
            </p>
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
            <Button type="submit" disabled={busy || !validStart || tooMany || count === 0}>
              {busy ? t('labels.preparing') : t('labels.download')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
