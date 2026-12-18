// Sensors, readings and rollups (ARCHITECTURE §11, docs/contracts/iot.md, DECISIONS B-87, B-88,
// B-89): enumerations, API types and request schemas.

import { z } from 'zod';
import { SERIES_RANGES, type SeriesPoint, type SeriesRange } from '../domain/telemetry.ts';
import { exportFormatSchema, listQuerySchema, versionSchema } from './common.ts';

/** A gauge is a level (pressure, temperature); a counter only grows (hours run, strokes). */
export const SENSOR_KINDS = ['gauge', 'counter'] as const;
export type SensorKind = (typeof SENSOR_KINDS)[number];

/** Aggregation periods of `reading_rollups`. */
export const ROLLUP_PERIODS = ['hour', 'day'] as const;
export type RollupPeriod = (typeof ROLLUP_PERIODS)[number];

/** Sensor keys (contracts/iot.md §1.1): lower-cased, a–z 0–9 _ -, at most 32. */
export const sensorKeySchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,31}$/,
    'must be 1–32 letters, digits, _ or -, starting with a letter or digit',
  );

/** Free text such as `bar`, `°C` or `mm/s` (B-88). */
export const sensorUnitSchema = z.string().trim().min(1, 'is required').max(16);

/** A sensor with its asset's code and its newest in-order reading. */
export type Sensor = {
  id: string;
  site_id: string;
  asset_id: string;
  asset_code: string;
  sensor_key: string;
  unit: string;
  kind: SensorKind;
  last_value: number | null;
  last_at: string | null;
  /** Readings or rollups exist: unit and kind can no longer change (B-89). */
  has_readings: boolean;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

/** `GET /assets/:id/sensors`: active sensors, archived ones too on request. */
export const assetSensorListQuerySchema = z.object({
  include_archived: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

/** `GET /sensors`: every sensor of the user's sites; `q` searches asset code and sensor key. */
export const sensorListQuerySchema = listQuerySchema(100, 500).extend({
  q: z.string().trim().max(100).optional(),
  site_id: z.uuid().optional(),
  format: exportFormatSchema,
});
export type SensorListQuery = z.infer<typeof sensorListQuerySchema>;

/** `POST /assets/:id/sensors`. The key never changes afterwards (B-89). */
export const createSensorSchema = z
  .object({
    op_id: z.uuid(),
    sensor_key: sensorKeySchema,
    unit: sensorUnitSchema,
    kind: z.enum(SENSOR_KINDS),
  })
  .strict();
export type CreateSensor = z.infer<typeof createSensorSchema>;

/**
 * `POST /sensors/:id/readings`: a meter reading entered by a user (B-99). `at` is when it was
 * read (RFC 3339 with an offset); a retry sends the same `at`.
 */
export const meterReadingSchema = z
  .object({
    value: z.number(),
    at: z.iso.datetime({ offset: true }),
  })
  .strict();
export type MeterReadingInput = z.infer<typeof meterReadingSchema>;

/** `PATCH /sensors/:id`: unit and kind, only while the sensor has no readings (B-89). */
export const updateSensorSchema = z
  .object({
    version: versionSchema,
    unit: sensorUnitSchema.optional(),
    kind: z.enum(SENSOR_KINDS).optional(),
  })
  .strict()
  .refine((v) => v.unit !== undefined || v.kind !== undefined, 'change at least one field');
export type UpdateSensor = z.infer<typeof updateSensorSchema>;

/** The columns of the sensor CSV import and export (B-89). */
export const SENSOR_COLUMNS = ['asset', 'sensor_key', 'unit', 'kind'] as const;

/** `GET /sensors/:id/readings`: the history of one sensor for a chart range (B-93). */
export const sensorReadingsQuerySchema = z.object({
  range: z.enum(SERIES_RANGES).default('24h'),
});

export type { SeriesPoint, SeriesRange };

/** One point per minute (24 h), UTC hour (7 d) or UTC day (90 d), oldest first. */
export type SensorSeries = {
  sensor_id: string;
  unit: string;
  range: SeriesRange;
  from: string;
  to: string;
  points: SeriesPoint[];
};
