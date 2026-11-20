// Sensors, readings and rollups (ARCHITECTURE §11, docs/contracts/iot.md, DECISIONS B-87, B-88).
// The request and response schemas are added with the sensor configuration and ingest tasks.

/** A gauge is a level (pressure, temperature); a counter only grows (hours run, strokes). */
export const SENSOR_KINDS = ['gauge', 'counter'] as const;
export type SensorKind = (typeof SENSOR_KINDS)[number];

/** Aggregation periods of `reading_rollups`. */
export const ROLLUP_PERIODS = ['hour', 'day'] as const;
export type RollupPeriod = (typeof ROLLUP_PERIODS)[number];
