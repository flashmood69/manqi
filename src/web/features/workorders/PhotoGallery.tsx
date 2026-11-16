// Photos of a work order (PRD WO-04, WO-05, DECISIONS B-49): a gallery of the timeline's photo
// events, and "Add photos" for those who execute the work. Each photo is resized in the
// browser (≤ 1600 px JPEG), uploaded under a new id (`PUT /files/:id`, B-47) and then attached
// (`POST /work-orders/:id/photos`).

import { useQueryClient } from '@tanstack/react-query';
import { type ChangeEvent, useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import type { WoEvent } from '../../../shared/schemas/work-orders.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { ApiError, api, uploadFile } from '../../lib/api.ts';
import { formatInstant } from '../../lib/format.ts';
import { PhotoReadError, resizePhoto } from '../../lib/image.ts';
import { cn } from '../../lib/utils.ts';
import { WO_KEY } from './common.tsx';

/** The URL a photo is shown from (the server checks who may see it). */
export function photoUrl(fileId: string): string {
  return `/api/v1/files/${fileId}`;
}

function photoError(err: unknown): string {
  if (err instanceof PhotoReadError) return t('wo.photo.error_read');
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'PAYLOAD_TOO_LARGE':
        return t('wo.photo.error_too_large');
      case 'UNSUPPORTED_MEDIA_TYPE':
        return t('wo.photo.error_read');
      case 'WO_CLOSED':
        return t('wo.error.closed');
    }
  }
  return saveErrorMessage(err, t('common.error.generic'));
}

export function PhotoGallery({
  woId,
  events,
  timeZone,
  mayAdd,
}: {
  woId: string;
  events: WoEvent[] | undefined;
  timeZone: string;
  mayAdd: boolean;
}) {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const photos = (events ?? []).filter(
    (e): e is WoEvent & { file_id: string } => e.event_type === 'photo' && e.file_id !== null,
  );

  async function addPhotos(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    // Allows choosing the same file again after a failure.
    event.target.value = '';
    if (files.length === 0) return;
    setError(null);
    setProgress({ done: 0, total: files.length });
    try {
      for (const [index, file] of files.entries()) {
        const photo = await resizePhoto(file);
        const fileId = newId();
        await uploadFile(fileId, photo);
        await api(`/work-orders/${woId}/photos`, {
          method: 'POST',
          body: { op_id: newId(), file_id: fileId },
        });
        setProgress({ done: index + 1, total: files.length });
      }
    } catch (err) {
      setError(photoError(err));
    } finally {
      setProgress(null);
      void queryClient.invalidateQueries({ queryKey: [...WO_KEY, woId, 'events'] });
    }
  }

  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t('wo.photos')}</h2>
        {mayAdd && (
          <label
            className={cn(
              'inline-flex h-11 cursor-pointer items-center rounded-md border bg-background px-4 text-sm font-medium shadow-xs hover:bg-accent',
              'has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
              progress && 'pointer-events-none opacity-50',
            )}
          >
            <input
              type="file"
              accept="image/*"
              multiple
              className="sr-only"
              disabled={progress !== null}
              onChange={(e) => void addPhotos(e)}
            />
            {t('wo.photo.add')}
          </label>
        )}
      </div>
      {progress && (
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          {t('wo.photo.uploading', { done: progress.done, total: progress.total })}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {photos.length === 0 ? (
        <p className="mt-2 text-muted-foreground">{t('wo.photos_empty')}</p>
      ) : (
        <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {photos.map((p) => {
            const label = t('wo.photo.alt', {
              name: p.user_name,
              time: formatInstant(p.occurred_at, timeZone),
            });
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
