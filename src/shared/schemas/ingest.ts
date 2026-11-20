// Sensor ingestion (docs/contracts/iot.md, DECISIONS B-87, B-90): the REST body, its answer,
// and the error report admins see per API key.
//
// The body schema checks only the shape (§2.1). Identifiers, values and instants are checked
// per reading, and a bad one is reported in `rejected` instead of refusing the request.

import { z } from 'zod';
import { MAX_READINGS, type ReadingRejection } from '../domain/ingest.ts';

/** One reading set: an asset, an optional instant and `{ sensor key: value }`. */
export const readingSetSchema = z
  .object({
    asset: z.string(),
    at: z.string().optional(),
    readings: z
      .record(z.string(), z.unknown())
      .refine((r) => Object.keys(r).length > 0, 'needs at least one reading'),
  })
  .strict();
export type ReadingSet = z.infer<typeof readingSetSchema>;

/** `POST /api/v1/ingest`: one set or an array of sets, at most 500 readings in all. */
export const ingestBodySchema = z
  .union([readingSetSchema.transform((set) => [set]), z.array(readingSetSchema).min(1)])
  .superRefine((sets, ctx) => {
    const count = sets.reduce((n, set) => n + Object.keys(set.readings).length, 0);
    if (count > MAX_READINGS) {
      ctx.addIssue({
        code: 'custom',
        message: `has ${count} readings; at most ${MAX_READINGS} are allowed`,
      });
    }
  });

/** A refused reading, or a refused set (`sensor: null`). */
export type RejectedReading = {
  index: number;
  asset: string;
  sensor: string | null;
  at: string;
  code: ReadingRejection;
  message: string;
};

export type IngestResult = {
  accepted: number;
  duplicates: number;
  rejected: RejectedReading[];
};

/** One entry of a key's error report (contracts/iot.md §5): identifiers only, no values. */
export type IngestReportEntry = {
  occurred_at: string;
  channel: 'rest' | 'mqtt';
  code: ReadingRejection;
  asset: string | null;
  sensor: string | null;
  at: string | null;
  topic: string | null;
};

/** `GET /api/v1/api-keys/:id/ingest-report`. `since`: the first counted event since start. */
export type IngestReport = {
  since: string | null;
  accepted: number;
  duplicates: number;
  rejected: Partial<Record<ReadingRejection, number>>;
  rate_limited: number;
  /** The last 50 rejections, newest first. */
  recent: IngestReportEntry[];
};
