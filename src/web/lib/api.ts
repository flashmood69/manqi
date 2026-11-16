// JSON calls to /api/v1 for online screens (ARCHITECTURE §8). Errors arrive as
// `{ error: { code, message, details } }` and are thrown as ApiError so screens can react to the
// stable code (e.g. CODE_TAKEN) and show their own translated text.

import type { ErrorCode } from '../../shared/errors.ts';

export class ApiError extends Error {
  readonly status: number;
  /** The server's error code, or `NETWORK` when the request did not get an answer. */
  readonly code: ErrorCode | 'NETWORK';
  readonly details: Record<string, unknown>;

  constructor(
    status: number,
    code: ErrorCode | 'NETWORK',
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function api<T>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'PATCH' | 'PUT'; body?: unknown } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: options.method ?? 'GET',
      ...(options.body !== undefined
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) }
        : {}),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'The server cannot be reached.');
  }
  return result<T>(res);
}

/**
 * Uploads a file under the client-chosen `id` (`PUT /files/:id`, DECISIONS B-47): the raw
 * content with its own type. A retry with the same id and content is safe.
 */
export async function uploadFile<T>(id: string, file: Blob): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1/files/${id}`, {
      method: 'PUT',
      headers: { 'content-type': file.type },
      body: file,
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'The server cannot be reached.');
  }
  return result<T>(res);
}

/** The JSON body of a successful answer, or the server's error as ApiError. */
async function result<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as unknown;
  if (res.ok) return data as T;
  const error = (
    data as {
      error?: { code?: ErrorCode; message?: string; details?: Record<string, unknown> };
    } | null
  )?.error;
  throw new ApiError(
    res.status,
    error?.code ?? 'INTERNAL_ERROR',
    error?.message ?? `Request failed (${res.status})`,
    error?.details ?? {},
  );
}
