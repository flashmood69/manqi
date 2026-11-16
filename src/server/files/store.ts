// The file store (DECISIONS A-08): uploaded files in a local directory,
// `MANQI_DATA_DIR/files`, behind a small interface so another store could replace it later.
// Files are stored under names the server generates (`YYYY/MM/<uuid>`), never under a name
// or id chosen by the client (ARCHITECTURE §9).

import { randomBytes } from 'node:crypto';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { newId } from '../../shared/ids.ts';

export type FileStore = {
  /** Writes the whole file atomically (a reader never sees half a file). */
  write: (storagePath: string, bytes: Uint8Array) => Promise<void>;
  /** Opens the file for reading; rejects when it is missing. */
  read: (storagePath: string) => Promise<Readable>;
  /** Removes the file; a missing file is not an error. */
  remove: (storagePath: string) => Promise<void>;
};

const STORAGE_PATH = /^\d{4}\/\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A new generated storage path for a file stored at `now` (UTC year and month folders). */
export function newStoragePath(now: Date): string {
  const year = String(now.getUTCFullYear()).padStart(4, '0');
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}/${month}/${newId()}`;
}

/** The store in `root` (created on first write). */
export function createLocalFileStore(root: string): FileStore {
  function fullPath(storagePath: string): string {
    // Only paths made by newStoragePath(): nothing can point outside `root`.
    if (!STORAGE_PATH.test(storagePath)) throw new Error('Invalid storage path');
    return path.join(root, ...storagePath.split('/'));
  }

  return {
    async write(storagePath, bytes) {
      const target = fullPath(storagePath);
      await mkdir(path.dirname(target), { recursive: true });
      const temporary = `${target}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        await writeFile(temporary, bytes, { flag: 'wx' });
        await rename(temporary, target);
      } catch (err) {
        await rm(temporary, { force: true });
        throw err;
      }
    },
    async read(storagePath) {
      const handle = await open(fullPath(storagePath), 'r');
      return handle.createReadStream();
    },
    async remove(storagePath) {
      await rm(fullPath(storagePath), { force: true });
    },
  };
}
