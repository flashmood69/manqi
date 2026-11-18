// Photos being added to a work order (PRD MOB-04, WO-05; DECISIONS B-49, B-79). Each photo is
// its own entry and goes through: waiting → preparing (resized in the browser) → uploading (with
// progress) → saving (attached to the WO) → gone (it is in the gallery now). One photo at a time,
// to keep memory low on phones. A failure stops only that photo: it keeps its resized image,
// file id and op_id, so Retry stores and attaches it once (B-47, B-49) and Discard drops it.
// Entries live in memory: leaving the page drops unsaved ones. With `save` (the execute screen,
// B-83) a prepared photo is handed to the offline outbox instead of uploaded: it is kept on the
// device with its op and pushed by the sync engine, photo first.

/** A resized photo ready to be stored with its op (offline outbox). */
export type PreparedPhoto = { fileId: string; opId: string; blob: Blob };

import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import { newId } from '../../../shared/ids.ts';
import { saveErrorMessage } from '../../admin/errors.ts';
import { ApiError, api, uploadFile } from '../../lib/api.ts';
import { PhotoReadError, resizePhoto } from '../../lib/image.ts';
import { requestSync } from '../../offline/engine.ts';
import { WO_KEY } from './common.tsx';

export type UploadStage = 'waiting' | 'preparing' | 'uploading' | 'saving' | 'failed';

export type PhotoUpload = {
  key: string;
  /** 1, 2, 3… in the order chosen: names the entry ("Photo 2"). */
  number: number;
  file: File;
  /** The resized JPEG, once made. */
  photo: Blob | null;
  /** An object URL of `photo` for the preview. */
  preview: string | null;
  fileId: string;
  opId: string;
  stage: UploadStage;
  /** Upload progress, 0–1. */
  progress: number;
  error: string | null;
  /** False when trying again cannot help (unreadable, too large, closed WO). */
  retryable: boolean;
};

const ACTIVE: readonly UploadStage[] = ['preparing', 'uploading', 'saving'];

/** The message for a failed photo, and whether Retry can help. */
export function photoFailure(err: unknown): { error: string; retryable: boolean } {
  if (err instanceof PhotoReadError) return { error: t('wo.photo.error_read'), retryable: false };
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'NETWORK':
        return { error: t('wo.photo.error_network'), retryable: true };
      case 'PAYLOAD_TOO_LARGE':
        return { error: t('wo.photo.error_too_large'), retryable: false };
      case 'UNSUPPORTED_MEDIA_TYPE':
        return { error: t('wo.photo.error_read'), retryable: false };
      case 'WO_CLOSED':
        return { error: t('wo.error.closed'), retryable: false };
    }
  }
  return { error: saveErrorMessage(err, t('common.error.generic')), retryable: true };
}

export function usePhotoUploads(woId: string, save?: (photo: PreparedPhoto) => Promise<void>) {
  const queryClient = useQueryClient();
  const [uploads, setUploads] = useState<PhotoUpload[]>([]);
  const counter = useRef(0);
  const previews = useRef(new Map<string, string>());

  const update = useCallback((key: string, patch: Partial<PhotoUpload>) => {
    setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...patch } : u)));
  }, []);

  const remove = useCallback((key: string) => {
    const url = previews.current.get(key);
    if (url) URL.revokeObjectURL(url);
    previews.current.delete(key);
    setUploads((list) => list.filter((u) => u.key !== key));
  }, []);

  // Previews of entries still shown when the page is left are released.
  useEffect(() => {
    const urls = previews.current;
    return () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  // The next waiting photo starts when none is in progress.
  useEffect(() => {
    if (uploads.some((u) => ACTIVE.includes(u.stage))) return;
    const next = uploads.find((u) => u.stage === 'waiting');
    if (!next) return;
    void (async () => {
      try {
        let photo = next.photo;
        if (!photo) {
          update(next.key, { stage: 'preparing' });
          photo = await resizePhoto(next.file);
          const preview = URL.createObjectURL(photo);
          previews.current.set(next.key, preview);
          update(next.key, { photo, preview });
        }
        if (save) {
          update(next.key, { stage: 'saving', progress: 1 });
          await save({ fileId: next.fileId, opId: next.opId, blob: photo });
          remove(next.key);
          return;
        }
        update(next.key, { stage: 'uploading', progress: 0 });
        await uploadFile(next.fileId, photo, (progress) => update(next.key, { progress }));
        update(next.key, { stage: 'saving', progress: 1 });
        await api(`/work-orders/${woId}/photos`, {
          method: 'POST',
          body: { op_id: next.opId, file_id: next.fileId },
        });
        remove(next.key);
        void queryClient.invalidateQueries({ queryKey: [...WO_KEY, woId, 'events'] });
        // Not a mutation: the work package is pulled again here (B-82).
        requestSync();
      } catch (err) {
        update(next.key, { stage: 'failed', ...photoFailure(err) });
      }
    })();
  }, [uploads, woId, update, remove, queryClient, save]);

  const add = useCallback((files: readonly File[]) => {
    setUploads((list) => [
      ...list,
      ...files.map((file) => {
        counter.current += 1;
        return {
          key: newId(),
          number: counter.current,
          file,
          photo: null,
          preview: null,
          fileId: newId(),
          opId: newId(),
          stage: 'waiting' as const,
          progress: 0,
          error: null,
          retryable: true,
        };
      }),
    ]);
  }, []);

  const retry = useCallback(
    (key: string) => update(key, { stage: 'waiting', error: null, progress: 0 }),
    [update],
  );

  return { uploads, add, retry, discard: remove };
}
