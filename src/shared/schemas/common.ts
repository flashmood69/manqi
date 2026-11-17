// Building blocks shared by the API schemas (ARCHITECTURE §8).

import { z } from 'zod';

/** Codes of sites and lookups (DECISIONS B-23): upper-cased, A–Z 0–9 _ -, at most 32. */
export const codeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    /^[A-Z0-9][A-Z0-9_-]{0,31}$/,
    'must be 1–32 letters, digits, _ or -, starting with a letter or digit',
  );

/** Trimmed, non-empty text such as a name or label. */
export function textSchema(max = 200) {
  return z.string().trim().min(1, 'is required').max(max);
}

/** Whether `zone` is a time zone this runtime knows (IANA names and `UTC`). */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** An IANA time zone such as `Europe/Rome`, or `UTC`. */
export const timeZoneSchema = z
  .string()
  .trim()
  .min(1, 'is required')
  .refine(isTimeZone, 'must be an IANA time zone such as Europe/Rome');

/** Optimistic concurrency: the version the client last saw (ARCHITECTURE §6.2). */
export const versionSchema = z.number().int().positive();

/** `?include_archived=true` and paging for lists (ARCHITECTURE §8). */
export function listQuerySchema(defaultLimit: number, maxLimit: number) {
  return z.object({
    include_archived: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit),
    offset: z.coerce.number().int().min(0).default(0),
  });
}

/** `:id` route parameter. */
export const idParamsSchema = z.object({ id: z.uuid() });

export type ListResponse<T> = { items: T[]; total: number };

/** `?format=csv|json` downloads the whole filtered list as a file (DECISIONS B-10). */
export const exportFormatSchema = z.enum(['csv', 'json']).optional();

/** Lists and reports that also print as PDF (B-16, B-75). */
export const exportOrPdfFormatSchema = z.enum(['csv', 'json', 'pdf']).optional();
