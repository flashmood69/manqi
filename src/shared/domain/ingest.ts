// Ingestion rules (docs/contracts/iot.md, DECISIONS B-07, B-87, B-90): pure checks of the
// identifiers, values and instants of incoming readings, shared by REST and MQTT ingestion.
// No I/O and no clock: `now` is passed in.

export type IotSettings = {
  /** Raw readings older than this are deleted, and refused at ingestion (`AT_TOO_OLD`). */
  raw_retention_days: number;
  /** Requests or messages per second per API key, REST and MQTT together. */
  ingest_rate_per_s: number;
};

/** The defaults of B-07 until settings are read from the `settings` table. */
export const DEFAULT_IOT_SETTINGS: IotSettings = {
  raw_retention_days: 90,
  ingest_rate_per_s: 10,
};

/** Readings per REST request or MQTT message (B-07). */
export const MAX_READINGS = 500;

/** Body and packet size in bytes (B-07). */
export const MAX_PAYLOAD_BYTES = 262_144;

/** How far ahead of the server clock a reading may be (B-07). */
export const FUTURE_TOLERANCE_MS = 5 * 60_000;

const DAY_MS = 86_400_000;

/** Why a reading (or its whole set) was refused (contracts/iot.md §4.2). */
export const READING_REJECTIONS = [
  'ASSET_UNKNOWN',
  'SENSOR_UNKNOWN',
  'VALUE_INVALID',
  'AT_INVALID',
  'AT_IN_FUTURE',
  'AT_TOO_OLD',
  'TOPIC_INVALID',
  'PAYLOAD_INVALID',
  'RATE_LIMITED',
] as const;
export type ReadingRejection = (typeof READING_REJECTIONS)[number];

const ASSET_CODE = /^[A-Z0-9][A-Z0-9_-]{0,31}$/;
const SENSOR_KEY = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** The asset code as stored (upper-cased, B-31), or null when it cannot be one. */
export function normalizeAssetCode(text: string): string | null {
  const code = text.trim().toUpperCase();
  return ASSET_CODE.test(code) ? code : null;
}

/** The sensor key as stored (lower-cased, B-88), or null when it cannot be one. */
export function normalizeSensorKey(text: string): string | null {
  const key = text.trim().toLowerCase();
  return SENSOR_KEY.test(key) ? key : null;
}

/** A value ManQI stores: a finite JSON number (contracts/iot.md §1.2). */
export function isReadingValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([Zz]|[+-]\d{2}:\d{2})$/;

/**
 * An RFC 3339 date-time with a `Z` or an offset, truncated to milliseconds; null for anything
 * else, including a local time without an offset and impossible dates such as 30 February.
 */
export function parseInstant(text: string): Date | null {
  const m = RFC3339.exec(text);
  if (!m) return null;
  const [, year, month, day, hour, minute, second, fraction = '', zone] = m as unknown as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string | undefined,
    string,
  ];
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  if (zone.length === 6 && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) {
    return null;
  }
  // The calendar date must exist; checked in UTC before the offset moves it.
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day)
  ) {
    return null;
  }
  const ms = fraction.slice(0, 3).padEnd(3, '0');
  const offset = zone.toUpperCase() === 'Z' ? 'Z' : zone;
  return new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}.${ms}${offset}`);
}

/** Whether the instant is within the accepted window around `now` (B-07). */
export function checkReadingTime(
  at: Date,
  now: Date,
  settings: Pick<IotSettings, 'raw_retention_days'>,
): 'AT_IN_FUTURE' | 'AT_TOO_OLD' | null {
  if (at.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) return 'AT_IN_FUTURE';
  if (at.getTime() < now.getTime() - settings.raw_retention_days * DAY_MS) return 'AT_TOO_OLD';
  return null;
}

/**
 * Raw readings are kept this many days longer than ingestion accepts them (B-92), so a late
 * reading near the edge always finds its whole hour and day still stored, and recomputing a
 * rollup never shrinks it.
 */
export const RETENTION_MARGIN_DAYS = 2;

/** Raw readings before this instant are deleted by `telemetry.retention` (B-92). */
export function retentionCutoff(
  now: Date,
  settings: Pick<IotSettings, 'raw_retention_days'>,
): Date {
  return new Date(now.getTime() - (settings.raw_retention_days + RETENTION_MARGIN_DAYS) * DAY_MS);
}

/**
 * The newest reading per sensor that is in order, i.e. later than the sensor's latest stored
 * reading (`lastAt`, null before the first). Out-of-order readings are stored but do not
 * become the sensor's latest value (contracts/iot.md §1.4). Ties keep the first reading.
 */
export function latestInOrder<R extends { sensor_id: string; at: Date }>(
  readings: readonly R[],
  lastAt: ReadonlyMap<string, Date | null>,
): Map<string, R> {
  const latest = new Map<string, R>();
  for (const reading of readings) {
    const stored = lastAt.get(reading.sensor_id) ?? null;
    if (stored !== null && reading.at.getTime() <= stored.getTime()) continue;
    const best = latest.get(reading.sensor_id);
    if (!best || reading.at.getTime() > best.at.getTime()) latest.set(reading.sensor_id, reading);
  }
  return latest;
}
