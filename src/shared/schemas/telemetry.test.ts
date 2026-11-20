import { expect, test } from 'vitest';
import {
  assetSensorListQuerySchema,
  createSensorSchema,
  ROLLUP_PERIODS,
  SENSOR_KINDS,
  sensorListQuerySchema,
  updateSensorSchema,
} from './telemetry.ts';

const OP_ID = '019a8c7e-0000-7000-8000-0000000000e1';

test('sensor kinds and rollup periods match the CHECKs of 0019_telemetry', () => {
  expect(SENSOR_KINDS).toEqual(['gauge', 'counter']);
  expect(ROLLUP_PERIODS).toEqual(['hour', 'day']);
});

test('create: the key is lower-cased and the unit trimmed (B-87, B-88)', () => {
  expect(
    createSensorSchema.parse({
      op_id: OP_ID,
      sensor_key: ' Bearing_Temp ',
      unit: ' °C ',
      kind: 'gauge',
    }),
  ).toEqual({ op_id: OP_ID, sensor_key: 'bearing_temp', unit: '°C', kind: 'gauge' });
  for (const bad of [
    { op_id: OP_ID, sensor_key: '_x', unit: 'bar', kind: 'gauge' },
    { op_id: OP_ID, sensor_key: 'a/b', unit: 'bar', kind: 'gauge' },
    { op_id: OP_ID, sensor_key: 'a'.repeat(33), unit: 'bar', kind: 'gauge' },
    { op_id: OP_ID, sensor_key: 'x', unit: ' ', kind: 'gauge' },
    { op_id: OP_ID, sensor_key: 'x', unit: 'u'.repeat(17), kind: 'gauge' },
    { op_id: OP_ID, sensor_key: 'x', unit: 'bar', kind: 'meter' },
    { op_id: OP_ID, sensor_key: 'x', unit: 'bar', kind: 'gauge', name: 'X' },
  ]) {
    expect(createSensorSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});

test('update: unit or kind with a version; the key cannot be sent', () => {
  expect(updateSensorSchema.parse({ version: 2, kind: 'counter' })).toEqual({
    version: 2,
    kind: 'counter',
  });
  expect(updateSensorSchema.safeParse({ version: 2 }).success).toBe(false);
  expect(updateSensorSchema.safeParse({ version: 2, sensor_key: 'x' }).success).toBe(false);
});

test('list queries: archived on request, paging and search', () => {
  expect(assetSensorListQuerySchema.parse({})).toEqual({ include_archived: false });
  expect(assetSensorListQuerySchema.parse({ include_archived: 'true' })).toEqual({
    include_archived: true,
  });
  expect(sensorListQuerySchema.parse({ q: ' pump ', limit: '10' })).toMatchObject({
    q: 'pump',
    limit: 10,
    offset: 0,
    include_archived: false,
  });
});
