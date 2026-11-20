import { expect, test } from 'vitest';
import { ROLLUP_PERIODS, SENSOR_KINDS } from './telemetry.ts';

test('sensor kinds and rollup periods match the CHECKs of 0019_telemetry', () => {
  expect(SENSOR_KINDS).toEqual(['gauge', 'counter']);
  expect(ROLLUP_PERIODS).toEqual(['hour', 'day']);
});
