// Photos of a work order (PRD WO-04, WO-05, MOB-04, DECISIONS B-49, B-79): a gallery of the
// timeline's photo events, and for those who execute the work *Take photo* (straight to the
// rear camera, `capture`) and *Choose photos* (several at once). Each new photo is a row with a
// preview and its state — preparing, uploading with progress, saving, or failed with the reason,
// Retry and Discard — until it is saved and shows in the gallery (photoUploads.ts).

import { Camera, ImagePlus } from 'lucide-react';
import { type ChangeEvent, useEffect, useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import type { WoEvent } from '../../../shared/schemas/work-orders.ts';
import { Button } from '../../components/ui/button.tsx';
import { formatInstant, formatPercent } from '../../lib/format.ts';
import { cn } from '../../lib/utils.ts';
import { getPhoto } from '../../offline/outbox.ts';
import { type PhotoUpload, type PreparedPhoto, usePhotoUploads } from './photoUploads.ts';

/** The URL a photo is shown from (the server checks who may see it). */
export function photoUrl(fileId: string): string {
  return `/api/v1/files/${fileId}`;
}

const PICKER_CLASS = cn(
  'inline-flex h-12 flex-1 cursor-pointer items-center justify-center gap-2 rounded-md border bg-background px-4 text-base font-medium shadow-xs hover:bg-accent',
  'has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
);

function stageText(upload: PhotoUpload): string {
  switch (upload.stage) {
    case 'waiting':
      return t('wo.photo.waiting');
    case 'preparing':
      return t('wo.photo.preparing');
    case 'uploading':
      return t('wo.photo.uploading_progress', { percent: formatPercent(upload.progress) });
    case 'saving':
      return t('wo.photo.saving');
    case 'failed':
      return upload.error ?? '';
  }
}

function UploadRow({
  upload,
  onRetry,
  onDiscard,
}: {
  upload: PhotoUpload;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const name = t('wo.photo.new', { number: upload.number });
  const failed = upload.stage === 'failed';
  return (
    <li className="flex items-center gap-3 rounded-md border p-2">
      {upload.preview ? (
        <img src={upload.preview} alt={name} className="size-14 shrink-0 rounded object-cover" />
      ) : (
        <span
          aria-hidden
          className="flex size-14 shrink-0 items-center justify-center rounded bg-muted"
        >
          <Camera className="size-5 text-muted-foreground" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{name}</p>
        <p className={cn('text-sm', failed ? 'text-destructive' : 'text-muted-foreground')}>
          {stageText(upload)}
        </p>
        {upload.stage === 'uploading' && (
          <progress
            className="mt-1 h-1.5 w-full"
            max={1}
            value={upload.progress}
            aria-label={t('wo.photo.progress_for', { name })}
          />
        )}
      </div>
      {failed && (
        <div className="flex shrink-0 flex-col gap-1">
          {upload.retryable && (
            <Button
              variant="outline"
              className="h-11"
              onClick={onRetry}
              aria-label={t('wo.photo.retry_for', { name })}
            >
              {t('tech.retry')}
            </Button>
          )}
          <Button
            variant="ghost"
            className="h-11"
            onClick={onDiscard}
            aria-label={t('wo.photo.discard_for', { name })}
          >
            {t('wo.photo.discard')}
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * Object URLs of photos kept on the device (offline outbox), by file id; released when they are
 * no longer shown or the page is left.
 */
function useLocalPhotos(fileIds: readonly string[]): ReadonlyMap<string, string> {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map());
  const key = fileIds.join(',');
  useEffect(() => {
    let cancelled = false;
    const made: string[] = [];
    void (async () => {
      const next = new Map<string, string>();
      for (const id of key === '' ? [] : key.split(',')) {
        const blob = await getPhoto(id);
        if (blob) {
          const url = URL.createObjectURL(blob);
          made.push(url);
          next.set(id, url);
        }
      }
      if (cancelled) for (const url of made) URL.revokeObjectURL(url);
      else setUrls(next);
    })();
    return () => {
      cancelled = true;
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [key]);
  return urls;
}

export function PhotoGallery({
  woId,
  events,
  timeZone,
  mayAdd,
  save,
  pendingIds = [],
}: {
  woId: string;
  events: WoEvent[] | undefined;
  timeZone: string;
  mayAdd: boolean;
  /** Stores new photos in the offline outbox instead of uploading them (B-83). */
  save?: (photo: PreparedPhoto) => Promise<void>;
  /** Timeline entries not synced yet: their photos are shown from the device. */
  pendingIds?: readonly string[];
}) {
  const { uploads, add, retry, discard } = usePhotoUploads(woId, save);
  const local = useLocalPhotos(
    (events ?? []).flatMap((e) =>
      e.event_type === 'photo' && e.file_id !== null && pendingIds.includes(e.id)
        ? [e.file_id]
        : [],
    ),
  );
  const photos = (events ?? []).filter(
    (e): e is WoEvent & { file_id: string } => e.event_type === 'photo' && e.file_id !== null,
  );

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    // Allows choosing the same file again later.
    event.target.value = '';
    if (files.length > 0) add(files);
  }

  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">{t('wo.photos')}</h2>
      {mayAdd && (
        <div className="mt-2 flex gap-2">
          <label className={PICKER_CLASS}>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              onChange={choose}
            />
            <Camera className="size-5" aria-hidden />
            {t('wo.photo.take')}
          </label>
          <label className={PICKER_CLASS}>
            <input type="file" accept="image/*" multiple className="sr-only" onChange={choose} />
            <ImagePlus className="size-5" aria-hidden />
            {t('wo.photo.choose')}
          </label>
        </div>
      )}
      {uploads.length > 0 && (
        <ul aria-label={t('wo.photo.adding')} aria-live="polite" className="mt-3 grid gap-2">
          {uploads.map((upload) => (
            <UploadRow
              key={upload.key}
              upload={upload}
              onRetry={() => retry(upload.key)}
              onDiscard={() => discard(upload.key)}
            />
          ))}
        </ul>
      )}
      {photos.length === 0 ? (
        uploads.length === 0 && <p className="mt-2 text-muted-foreground">{t('wo.photos_empty')}</p>
      ) : (
        <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {photos.map((p) => {
            const label = t('wo.photo.alt', {
              name: p.user_name,
              time: formatInstant(p.occurred_at, timeZone),
            });
            const pending = pendingIds.includes(p.id);
            if (pending) {
              const url = local.get(p.file_id);
              return (
                <li key={p.id}>
                  {url ? (
                    <img
                      src={url}
                      alt={label}
                      className="aspect-square w-full rounded-md border object-cover"
                    />
                  ) : (
                    <span
                      role="img"
                      aria-label={label}
                      className="flex aspect-square w-full items-center justify-center rounded-md border bg-muted"
                    >
                      <Camera className="size-6 text-muted-foreground" aria-hidden />
                    </span>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t('offline.waiting_to_sync')}
                  </p>
                </li>
              );
            }
            return (
              <li key={p.id}>
                <a href={photoUrl(p.file_id)} target="_blank" rel="noopener" aria-label={label}>
                  <img
                    src={photoUrl(p.file_id)}
                    alt={label}
                    loading="lazy"
                    className="aspect-square w-full rounded-md border object-cover"
                  />
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
