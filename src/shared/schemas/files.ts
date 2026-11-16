// Uploaded files (ARCHITECTURE §9, DECISIONS B-47): the API type. The upload itself is the
// raw file as the body of `PUT /api/v1/files/:id`, with the file's own Content-Type.

import type { FileMimeType } from '../files.ts';

/** A stored file as the API returns it (never its storage path). */
export type FileInfo = {
  id: string;
  mime_type: FileMimeType;
  size_bytes: number;
  /** Hex SHA-256 of the content. */
  sha256: string;
  /** The record the file is attached to; both null until it is attached. */
  owner_type: string | null;
  owner_id: string | null;
  site_id: string | null;
  uploaded_by: string | null;
  created_at: string;
};
