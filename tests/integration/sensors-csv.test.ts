// Sensor CSV import and export (PRD PLT-04; DECISIONS B-10, B-26, B-89). The export has the
// import columns, so an export imports again unchanged.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { parseCsv } from '../../src/shared/csv.ts';
import { insertAsset, insertSensor, insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-20T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string; code: string };
let siteB: { id: string; code: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'IA' });
  siteB = await insertSite(t.db, { code: 'IB' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
});
afterAll(() => t.close());

function importCsv(who: SignedIn | null, csv: string, dryRun = false) {
  return t.app.inject({
    method: 'POST',
    url: '/api/v1/sensors/import',
    headers: who ? who.headers : SAME_ORIGIN,
    payload: { csv, dry_run: dryRun },
  });
}

function get(url: string, who: SignedIn) {
  return t.app.inject({ method: 'GET', url: `/api/v1${url}`, headers: who.headers });
}

async function sensorsOf(assetId: string) {
  return t.db
    .selectFrom('sensors')
    .select(['sensor_key', 'unit', 'kind', 'version', 'archived_at'])
    .where('asset_id', '=', assetId)
    .orderBy('sensor_key')
    .execute();
}

describe('POST /api/v1/sensors/import', () => {
  test('creates and updates sensors by asset and key; a dry run writes nothing; re-import is unchanged', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id, code: 'IM-PUMP' });
    await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: pump.id,
      sensor_key: 'amps',
      unit: 'mA',
      kind: 'gauge',
    });
    const csv = 'Asset;Sensor_Key;Unit;Kind\nim-pump;Pressure;bar;gauge\nIM-PUMP;amps;A; Gauge\n';

    const dry = await importCsv(manager, csv, true);
    expect(dry.statusCode).toBe(200);
    expect(dry.json()).toMatchObject({
      dry_run: true,
      applied: false,
      rows: 2,
      errors: [],
      plan: { create: 1, update: 1, unchanged: 0 },
    });
    expect((await sensorsOf(pump.id)).map((s) => s.sensor_key)).toEqual(['amps']);

    const res = await importCsv(manager, csv);
    expect(res.json()).toMatchObject({ applied: true, plan: { create: 1, update: 1 } });
    expect(await sensorsOf(pump.id)).toEqual([
      { sensor_key: 'amps', unit: 'A', kind: 'gauge', version: 2, archived_at: null },
      { sensor_key: 'pressure', unit: 'bar', kind: 'gauge', version: 1, archived_at: null },
    ]);
    const events = await t.db
      .selectFrom('audit_events')
      .select(['action', 'site_id', 'details'])
      .where('entity_type', '=', 'sensor')
      .where('actor_id', '=', manager.user.id)
      .orderBy('action')
      .execute();
    expect(events).toEqual([
      {
        action: 'sensor.create',
        site_id: siteA.id,
        details: expect.objectContaining({ sensor_key: 'pressure', via: 'import' }),
      },
      {
        action: 'sensor.update',
        site_id: siteA.id,
        details: {
          sensor_key: 'amps',
          changes: { unit: { from: 'mA', to: 'A' } },
          via: 'import',
        },
      },
    ]);

    const again = await importCsv(manager, csv);
    expect(again.json()).toMatchObject({ plan: { create: 0, update: 0, unchanged: 2 } });
  });

  test('every problem is reported with its row; nothing is written', async () => {
    const own = await insertAsset(t.db, { site_id: siteA.id, code: 'IM-OWN' });
    const used = await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: own.id,
      sensor_key: 'temp',
      unit: '°C',
    });
    await t.db
      .insertInto('readings')
      .values({ sensor_id: used.id, at: new Date('2026-11-20T08:00:00Z'), value: 60 })
      .execute();
    await insertAsset(t.db, { site_id: siteB.id, code: 'IM-FOREIGN' });
    await insertAsset(t.db, { site_id: siteA.id, code: 'IM-GONE', archived_at: NOW });
    const csv = [
      'asset,sensor_key,unit,kind',
      'IM-OWN,new,bar,gauge',
      'IM-NONE,x,bar,gauge',
      'IM-FOREIGN,x,bar,gauge',
      'IM-GONE,x,bar,gauge',
      'IM-OWN,temp,K,gauge',
      'IM-OWN,a/b,,meter',
      'IM-OWN,NEW,bar,gauge',
    ].join('\n');
    const res = await importCsv(manager, csv);
    expect(res.statusCode).toBe(422);
    const errors = res.json().error.details.report.errors as {
      row: number;
      column: string;
    }[];
    expect(errors.map((e) => [e.row, e.column])).toEqual([
      [3, 'asset'],
      [4, 'asset'],
      [5, 'asset'],
      [6, 'unit'],
      [7, 'sensor_key'],
      [7, 'unit'],
      [7, 'kind'],
      [8, 'sensor_key'],
    ]);
    expect((await sensorsOf(own.id)).map((s) => s.sensor_key)).toEqual(['temp']);
  });

  test('archived sensors are updated and stay archived; only Admins and Managers import', async () => {
    const asset = await insertAsset(t.db, { site_id: siteB.id, code: 'IM-ARCH' });
    await insertSensor(t.db, {
      site_id: siteB.id,
      asset_id: asset.id,
      sensor_key: 'flow',
      unit: 'l/min',
      archived_at: NOW,
    });
    const csv = 'asset,sensor_key,unit,kind\nIM-ARCH,flow,m3/h,counter\n';
    expect((await importCsv(technician, csv)).statusCode).toBe(403);
    expect((await importCsv(requester, csv)).statusCode).toBe(403);
    expect((await importCsv(null, csv)).statusCode).toBe(401);
    expect((await importCsv(admin, csv)).json().applied).toBe(true);
    expect(await sensorsOf(asset.id)).toEqual([
      { sensor_key: 'flow', unit: 'm3/h', kind: 'counter', version: 2, archived_at: NOW },
    ]);
  });
});

describe('GET /api/v1/sensors?format=csv', () => {
  test('the export has the import columns and imports again unchanged', async () => {
    const asset = await insertAsset(t.db, { site_id: siteA.id, code: 'EX-PUMP' });
    await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: asset.id,
      sensor_key: 'express',
      unit: 'bar',
    });
    await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: asset.id,
      sensor_key: 'exhours',
      unit: 'h',
      kind: 'counter',
    });
    const res = await get('/sensors?q=EX-PUMP&format=csv', technician);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const rows = parseCsv(res.body.replace(/^﻿/, ''));
    expect(rows).toEqual([
      ['asset', 'sensor_key', 'unit', 'kind'],
      ['EX-PUMP', 'exhours', 'h', 'counter'],
      ['EX-PUMP', 'express', 'bar', 'gauge'],
    ]);
    const again = await importCsv(manager, res.body.replace(/^﻿/, ''));
    expect(again.json()).toMatchObject({ plan: { create: 0, update: 0, unchanged: 2 } });

    const json = await get('/sensors?q=EX-PUMP&format=json', technician);
    expect(json.json().items).toHaveLength(2);
    expect((await get('/sensors?format=csv', requester)).statusCode).toBe(403);
  });
});
