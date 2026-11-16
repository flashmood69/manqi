// Uploaded files (ARCHITECTURE §9, §10, DECISIONS A-08, B-47).
//
// `PUT /files/:id` takes a client-chosen id, so an offline client can upload a photo before
// the command that attaches it: a retry with the same id and content returns the stored file
// and records nothing. A file not attached yet is readable only by its uploader; once
// attached, by whoever may view the record it belongs to (attaching comes with the features
// that own files, e.g. photos on work orders).

import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { Selectable } from 'kysely';
import { type Action, can } from '../../../shared/domain/permissions.ts';
import { AppError } from '../../../shared/errors.ts';
import { detectFileType, type FileMimeType } from '../../../shared/files.ts';
import type { SessionUser } from '../../../shared/schemas/auth.ts';
import type { FileInfo } from '../../../shared/schemas/files.ts';
import { audit, userActor } from '../../audit.ts';
import type { Db } from '../../db/connection.ts';
import type { FilesTable } from '../../db/schema.ts';
import { type FileStore, newStoragePath } from '../../files/store.ts';

export type FilesContext = { db: Db; now: Date; user: SessionUser; files: FileStore };

type FileRow = Selectable<FilesTable>;

/** Who may read an attached file: the viewers of its owner, per owner type. */
const OWNER_VIEW_ACTION: Record<string, Action> = {
  work_order: 'work_orders.view',
};

function toFileInfo(row: FileRow): FileInfo {
  return {
    id: row.id,
    mime_type: row.mime_type,
    size_bytes: row.size_bytes,
    sha256: row.sha256,
    owner_type: row.owner_type,
    owner_id: row.owner_id,
    site_id: row.site_id,
    uploaded_by: row.uploaded_by,
    created_at: row.created_at.toISOString(),
  };
}

function notFound(id: string): AppError {
  return new AppError('NOT_FOUND', 'File not found.', { id });
}

/** A retry is the same user sending the same content again; anything else is a conflict. */
function sameUpload(row: FileRow, user: SessionUser, sha256: string): boolean {
  return row.uploaded_by === user.id && row.sha256 === sha256;
}

function idTaken(id: string): AppError {
  return new AppError('FILE_ID_TAKEN', 'A different file was already stored with this id.', {
    id,
  });
}

/**
 * Stores an upload. `declaredType` is the request's Content-Type (without parameters); the
 * magic bytes decide, and both must agree. `created` is false for a retry.
 */
export async function uploadFile(
  ctx: FilesContext,
  id: string,
  declaredType: string | undefined,
  bytes: Uint8Array,
): Promise<{ file: FileInfo; created: boolean }> {
  if (bytes.length === 0) {
    throw new AppError('VALIDATION_FAILED', 'The request is invalid.', {
      issues: [{ path: 'body', message: 'the file is empty' }],
    });
  }
  const detected = detectFileType(bytes);
  if (detected === null || detected !== declaredType) {
    throw new AppError(
      'UNSUPPORTED_MEDIA_TYPE',
      'Only JPEG, PNG, WebP and PDF files are accepted, sent with their own Content-Type.',
    );
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  const existing = await ctx.db
    .selectFrom('files')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (existing) {
    if (!sameUpload(existing, ctx.user, sha256)) throw idTaken(id);
    return { file: toFileInfo(existing), created: false };
  }

  // The file first, then its row: a row never points to a file that is not there. When the
  // row is not written (error, or a parallel upload of the same id won), the file goes again.
  const storagePath = newStoragePath(ctx.now);
  await ctx.files.write(storagePath, bytes);
  let inserted: FileRow | undefined;
  try {
    inserted = await ctx.db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('files')
        .values({
          id,
          storage_path: storagePath,
          mime_type: detected satisfies FileMimeType,
          size_bytes: bytes.length,
          sha256,
          uploaded_by: ctx.user.id,
          created_at: ctx.now,
          updated_at: ctx.now,
        })
        .onConflict((oc) => oc.column('id').doNothing())
        .returningAll()
        .executeTakeFirst();
      if (row) {
        await audit(
          trx,
          { now: ctx.now, actor: userActor(ctx.user) },
          {
            action: 'file.upload',
            entity_type: 'file',
            entity_id: id,
            details: { mime_type: detected, size_bytes: bytes.length, sha256 },
          },
        );
      }
      return row;
    });
  } finally {
    if (!inserted) await ctx.files.remove(storagePath);
  }
  if (inserted) return { file: toFileInfo(inserted), created: true };

  const winner = await ctx.db
    .selectFrom('files')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  if (!sameUpload(winner, ctx.user, sha256)) throw idTaken(id);
  return { file: toFileInfo(winner), created: false };
}

/** Whether the user may read the file (the rule of B-47). */
function mayRead(user: SessionUser, row: FileRow): boolean {
  if (row.archived_at !== null) return false;
  if (row.owner_type === null) return row.uploaded_by === user.id;
  const action = OWNER_VIEW_ACTION[row.owner_type];
  return action !== undefined && can(user, action, { site_id: row.site_id });
}

/** A file the user may read, with its content; others are not found. */
export async function openFile(
  ctx: FilesContext,
  id: string,
): Promise<{ file: FileInfo; content: Readable }> {
  const row = await ctx.db.selectFrom('files').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row || !mayRead(ctx.user, row)) throw notFound(id);
  return { file: toFileInfo(row), content: await ctx.files.read(row.storage_path) };
}
