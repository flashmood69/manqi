// A sensor's history for the asset page's charts (PRD IOT-06, IOT-07; DECISIONS B-92, B-93):
// raw readings per minute for 24 h, hourly rollups for 7 d, daily rollups for 90 d.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertSensor, insertSite } from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-20T12:34:56.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let sensorId: string;
let technician: SignedIn;
let managerB: SignedIn;
let requester: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'RA' });
  siteB = await insertSite(t.db, { code: 'RB' });
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  const asset = await insertAsset(t.db, { site_id: siteA.id, code: 'RD-PUMP' });
  sensorId = (
    await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: asset.id,
      sensor_key: 'pressure',
      unit: 'bar',
      archived_at: NOW,
    })
  ).id;
  const readings: [string, number][] = [
    // Older than 24 h: not in the 24 h view.
    ['2026-11-19T12:34:00.000Z', 99],
    ['2026-11-19T12:35:10.000Z', 1],
    // Two in one minute become one point.
    ['2026-11-20T12:00:05.000Z', 2],
    ['2026-11-20T12:00:45.000Z', 4],
    ['2026-11-20T12:34:56.000Z', 6],
  ];
  await t.db
    .insertInto('readings')
    .values(readings.map(([at, value]) => ({ sensor_id: sensorId, at: new Date(at), value })))
    .execute();
  const rollup = (
    period: 'hour' | 'day',
    at: string,
    min: number,
    max: number,
    sum: number,
    count: number,
  ) => ({
    sensor_id: sensorId,
    period,
    bucket_at: new Date(at),
    min,
    max,
    sum,
    count,
  });
  await t.db
    .insertInto('reading_rollups')
    .values([
      // 168 hours back from the current hour is 13:00 on the 13th; 12:00 is outside.
      rollup('hour', '2026-11-13T12:00:00Z', 0, 0, 0, 1),
      rollup('hour', '2026-11-13T13:00:00Z', 1, 3, 4, 2),
      rollup('hour', '2026-11-20T12:00:00Z', 2, 6, 12, 3),
      // 90 days including today start on 23 August.
      rollup('day', '2026-08-22T00:00:00Z', 0, 0, 0, 1),
      rollup('day', '2026-08-23T00:00:00Z', 5, 5, 10, 2),
      rollup('day', '2026-11-20T00:00:00Z', 2, 6, 12, 3),
    ])
    .execute();
});
afterAll(() => t.close());

function get(range: string | null, who: SignedIn, id = sensorId) {
  return t.app.inject({
    method: 'GET',
    url: `/api/v1/sensors/${id}/readings${range === null ? '' : `?range=${range}`}`,
    headers: who.headers,
  });
}

describe('GET /api/v1/sensors/:id/readings', () => {
  test('24 h (default): raw readings grouped per minute, oldest first', async () => {
    const res = await get(null, technician);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      sensor_id: sensorId,
      unit: 'bar',
      range: '24h',
      from: '2026-11-19T12:34:56.000Z',
      to: '2026-11-20T12:34:56.000Z',
      points: [
        { at: '2026-11-19T12:35:00.000Z', min: 1, max: 1, avg: 1, count: 1 },
        { at: '2026-11-20T12:00:00.000Z', min: 2, max: 4, avg: 3, count: 2 },
        { at: '2026-11-20T12:34:00.000Z', min: 6, max: 6, avg: 6, count: 1 },
      ],
    });
  });

  test('7 d: the hourly rollups of the last 168 UTC hours', async () => {
    const res = await get('7d', technician);
    expect(res.json()).toMatchObject({
      range: '7d',
      from: '2026-11-13T13:00:00.000Z',
      points: [
        { at: '2026-11-13T13:00:00.000Z', min: 1, max: 3, avg: 2, count: 2 },
        { at: '2026-11-20T12:00:00.000Z', min: 2, max: 6, avg: 4, count: 3 },
      ],
    });
  });

  test('90 d: the daily rollups of the last 90 UTC days', async () => {
    const res = await get('90d', technician);
    expect(res.json()).toMatchObject({
      range: '90d',
      from: '2026-08-23T00:00:00.000Z',
      points: [
        { at: '2026-08-23T00:00:00.000Z', min: 5, max: 5, avg: 5, count: 2 },
        { at: '2026-11-20T00:00:00.000Z', min: 2, max: 6, avg: 4, count: 3 },
      ],
    });
  });

  test('an empty range has no points', async () => {
    const asset = await insertAsset(t.db, { site_id: siteA.id, code: 'RD-EMPTY' });
    const empty = await insertSensor(t.db, { site_id: siteA.id, asset_id: asset.id });
    for (const range of ['24h', '7d', '90d']) {
      expect((await get(range, technician, empty.id)).json().points).toEqual([]);
    }
  });

  test('an unknown range is refused; requesters and other sites cannot read it', async () => {
    expect((await get('1y', technician)).statusCode).toBe(400);
    expect((await get('24h', requester)).statusCode).toBe(403);
    expect((await get('24h', managerB)).statusCode).toBe(404);
    expect((await get('24h', technician, newId())).statusCode).toBe(404);
  });
});
