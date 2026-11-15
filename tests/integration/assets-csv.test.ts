// Asset CSV export and import (PRD PLT-04, DECISIONS B-10, B-26, B-37).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { parseCsv } from '../../src/shared/csv.ts';
import type { FieldDef } from '../../src/shared/domain/custom-fields.ts';
import { insertAsset, insertAssetType, insertLookup, insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

const PUMP_FIELDS: FieldDef[] = [
  { key: 'serial_no', label: 'Serial number', type: 'text', required: true },
  { key: 'power_kw', label: 'Power', type: 'number', required: false },
  { key: 'installed_on', label: 'Installed', type: 'date', required: false },
];
const FAN_FIELDS: FieldDef[] = [
  { key: 'airflow', label: 'Airflow', type: 'number', required: false },
  {
    key: 'drive',
    label: 'Drive',
    type: 'select',
    required: false,
    options: ['Belt', 'Direct'],
  },
];

let t: TestApp;
let siteA: { id: string; code: string };
let siteB: { id: string; code: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let high: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'CSV-A' });
  siteB = await insertSite(t.db, { code: 'CSV-B' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  await insertAssetType(t.db, {
    code: 'PUMP',
    name: 'Pump',
    field_defs: JSON.stringify(PUMP_FIELDS),
  });
  await insertAssetType(t.db, { code: 'FAN', name: 'Fan', field_defs: JSON.stringify(FAN_FIELDS) });
  await insertAssetType(t.db, { code: 'OLDTYPE', name: 'Old', archived_at: NOW });
  high = await insertLookup(t.db, { category: 'criticality', code: 'HIGH' });
  await insertLookup(t.db, { category: 'criticality', code: 'GONE', archived_at: NOW });
});
afterAll(() => t.close());

function get(url: string, who: SignedIn | null) {
  return t.app.inject({ method: 'GET', url, headers: who ? who.headers : SAME_ORIGIN });
}

function importCsv(who: SignedIn | null, csv: string, dryRun: boolean) {
  return t.app.inject({
    method: 'POST',
    url: '/api/v1/assets/import',
    headers: who ? who.headers : SAME_ORIGIN,
    payload: { csv, dry_run: dryRun },
  });
}

/** CSV lines joined with CRLF. */
function csv(...lines: string[]): string {
  return lines.join('\r\n');
}

async function byCode(code: string) {
  return t.db.selectFrom('assets').selectAll().where('code', '=', code).executeTakeFirstOrThrow();
}

async function auditOf(id: string) {
  return t.db
    .selectFrom('audit_events')
    .select(['action', 'site_id', 'details'])
    .where('entity_id', '=', id)
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
}

const HEADER = 'site,code,name,kind,parent,type,criticality,status';

describe('POST /api/v1/assets/import', () => {
  test('dry run reports the plan and writes nothing; then the import creates a tree', async () => {
    const file = csv(
      `${HEADER},cf.serial_no,cf.power_kw,cf.installed_on`,
      // The child comes before its parent: rows may be in any order.
      'csv-a,IM-P1,Feed pump,equipment,IM-HALL,pump,high,down,SN-1,7.5,2024-03-01',
      'CSV-A,IM-HALL,Hall,location,,,,,,,',
      'CSV-A,IM-SEAL,Seal,component,IM-P1,,,,,,',
    );
    const dry = await importCsv(manager, file, true);
    expect(dry.statusCode).toBe(200);
    expect(dry.json()).toEqual({
      dry_run: true,
      applied: false,
      rows: 3,
      errors: [],
      plan: { create: 3, update: 0, unchanged: 0 },
    });
    expect(
      await t.db.selectFrom('assets').select('id').where('code', 'like', 'IM-%').execute(),
    ).toEqual([]);

    const res = await importCsv(manager, file, false);
    expect(res.json()).toMatchObject({ applied: true, plan: { create: 3 } });
    const hall = await byCode('IM-HALL');
    const pump = await byCode('IM-P1');
    const seal = await byCode('IM-SEAL');
    expect(hall).toMatchObject({
      site_id: siteA.id,
      kind: 'location',
      parent_id: null,
      status: 'operational',
    });
    expect(pump).toMatchObject({
      parent_id: hall.id,
      status: 'down',
      criticality_id: high.id,
      custom_fields: { serial_no: 'SN-1', power_kw: 7.5, installed_on: '2024-03-01' },
      search_text: 'im-p1 feed pump sn-1 7.5 2024-03-01',
    });
    expect(seal.parent_id).toBe(pump.id);
    expect(await auditOf(pump.id)).toEqual([
      {
        action: 'asset.create',
        site_id: siteA.id,
        details: expect.objectContaining({ code: 'IM-P1', status: 'down', via: 'import' }),
      },
    ]);

    // The same file again changes nothing.
    const again = await importCsv(manager, file, false);
    expect(again.json().plan).toEqual({ create: 0, update: 0, unchanged: 3 });
  });

  test('updates: changed fields, a status change audited as asset.status; left-out columns keep values', async () => {
    const hall = await insertAsset(t.db, { site_id: siteA.id, kind: 'location', code: 'UP-HALL' });
    const pump = await insertAsset(t.db, {
      site_id: siteA.id,
      code: 'UP-P1',
      name: 'Pump',
      parent_id: hall.id,
      type_id: (
        await t.db
          .selectFrom('asset_types')
          .select('id')
          .where('code', '=', 'PUMP')
          .executeTakeFirstOrThrow()
      ).id,
      criticality_id: high.id,
      custom_fields: JSON.stringify({ serial_no: 'SN-9', power_kw: 3 }),
    });
    // No parent, type, criticality or cf.serial_no column: those stay as they are.
    const file = csv(
      'site,code,name,kind,status,cf.power_kw',
      'CSV-A,UP-P1,Main pump,equipment,degraded,',
    );
    const res = await importCsv(admin, file, false);
    expect(res.json()).toMatchObject({ applied: true, plan: { update: 1 } });
    const after = await byCode('UP-P1');
    expect(after).toMatchObject({
      name: 'Main pump',
      parent_id: hall.id,
      criticality_id: high.id,
      status: 'degraded',
      custom_fields: { serial_no: 'SN-9' },
      version: 2,
    });
    expect(await auditOf(pump.id)).toEqual([
      {
        action: 'asset.update',
        site_id: siteA.id,
        details: {
          changes: {
            name: { from: 'Pump', to: 'Main pump' },
            custom_fields: { from: { serial_no: 'SN-9', power_kw: 3 }, to: { serial_no: 'SN-9' } },
          },
          via: 'import',
        },
      },
      {
        action: 'asset.status',
        site_id: siteA.id,
        details: { code: 'UP-P1', from: 'operational', to: 'degraded', note: 'CSV import' },
      },
    ]);
  });

  test('archived assets can be updated and stay archived', async () => {
    await insertAsset(t.db, { site_id: siteA.id, code: 'ARCH-1', name: 'Old', archived_at: NOW });
    const res = await importCsv(
      manager,
      csv('site,code,name,kind', 'CSV-A,ARCH-1,Renamed,equipment'),
      false,
    );
    expect(res.json().plan.update).toBe(1);
    expect(await byCode('ARCH-1')).toMatchObject({ name: 'Renamed', archived_at: NOW });
  });

  test('every row problem is reported with row and column; nothing is written', async () => {
    await insertAsset(t.db, { site_id: siteB.id, code: 'ERR-B1', kind: 'location' });
    await insertAsset(t.db, {
      site_id: siteA.id,
      code: 'ERR-GONE',
      kind: 'location',
      archived_at: NOW,
    });
    await insertAsset(t.db, { site_id: siteA.id, code: 'ERR-MOVE' });
    const file = csv(
      `${HEADER},cf.serial_no,cf.power_kw,cf.airflow`,
      'NOSITE,ERR-1,X,equipment,,,,,,,', // 2: unknown site
      'CSV-A,ERR-2,X,equipment,NOPE,,,,,,', // 3: unknown parent
      'CSV-A,ERR-3,X,equipment,ERR-B1,,,,,,', // 4: parent in another site
      'CSV-A,ERR-4,X,equipment,ERR-GONE,,,,,,', // 5: archived parent
      'CSV-A,ERR-5,X,component,,,,,,,', // 6: component at the top
      'CSV-A,ERR-6,X,equipment,,NOTYPE,,,,,', // 7: unknown type
      'CSV-A,ERR-7,X,equipment,,OLDTYPE,,,,,', // 8: archived type
      'CSV-A,ERR-8,X,equipment,,,GONE,,,,', // 9: archived criticality
      'CSV-A,ERR-9,X,equipment,,PUMP,,,,fast,', // 10: required field missing, bad number
      'CSV-A,ERR-10,X,equipment,,PUMP,,,SN,,12', // 11: field of another type
      'CSV-B,ERR-MOVE,X,equipment,,,,,,,', // 12: the site of an existing asset cannot change
      'CSV-A,ERR-11,X,shed,,,,,,,', // 13: unknown kind
      'CSV-A,ERR-12,X,equipment,,,,broken,,,', // 14: unknown status
    );
    const res = await importCsv(admin, file, false);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('IMPORT_INVALID');
    const errors = res
      .json()
      .error.details.report.errors.map(
        (e: { row: number; column: string | null }) => `${e.row}:${e.column}`,
      );
    expect(errors).toEqual([
      '2:site',
      '3:parent',
      '4:parent',
      '5:parent',
      '6:parent',
      '7:type',
      '8:type',
      '9:criticality',
      '10:cf.serial_no',
      '10:cf.power_kw',
      '11:cf.airflow',
      '12:site',
      '13:kind',
      '14:status',
    ]);
    expect(
      await t.db
        .selectFrom('assets')
        .select('id')
        .where('code', 'like', 'ERR-_%')
        .where('code', 'not in', ['ERR-B1', 'ERR-GONE', 'ERR-MOVE'])
        .execute(),
    ).toEqual([]);
  });

  test('cycles within the file and children that no longer fit are refused', async () => {
    const line = await insertAsset(t.db, { site_id: siteA.id, code: 'CY-LINE' });
    await insertAsset(t.db, { site_id: siteA.id, code: 'CY-SKID', parent_id: line.id });
    const file = csv(
      'site,code,name,kind,parent',
      'CSV-A,CY-1,One,equipment,CY-2',
      'CSV-A,CY-2,Two,equipment,CY-1',
      // The line holds equipment, so it cannot become a component (under the skid would also be a cycle).
      'CSV-A,CY-LINE,Line,component,CY-SKID',
    );
    const res = await importCsv(admin, file, true);
    expect(
      res
        .json()
        .errors.map((e: { row: number; column: string; message: string }) => [
          e.row,
          e.column,
          e.message,
        ]),
    ).toEqual([
      [2, 'parent', 'cannot be the asset itself or one of its descendants'],
      [3, 'parent', 'cannot be the asset itself or one of its descendants'],
      [4, 'parent', 'cannot be the asset itself or one of its descendants'],
    ]);
  });

  test('managers import only into their own sites', async () => {
    const res = await importCsv(
      manager,
      csv('site,code,name,kind', 'CSV-B,MGR-1,X,location'),
      true,
    );
    expect(res.json().errors).toEqual([
      { row: 2, column: 'site', message: 'you do not manage assets of this site' },
    ]);
  });

  test('file problems: unknown columns (including cf.* of no type), missing required columns', async () => {
    const res = await importCsv(
      admin,
      csv('site,code,name,cf.colour,extra', 'CSV-A,F-1,X,red,1'),
      true,
    );
    expect(res.json().errors.map((e: { column: string }) => e.column)).toEqual([
      'cf.colour',
      'extra',
      'kind',
    ]);
  });

  test('technicians and requesters cannot import; signed out 401', async () => {
    for (const who of [technician, requester]) {
      expect((await importCsv(who, csv('site,code,name,kind'), true)).statusCode).toBe(403);
    }
    expect((await importCsv(null, csv('site,code,name,kind'), true)).statusCode).toBe(401);
  });
});

describe('GET /api/v1/assets?format=csv', () => {
  beforeAll(async () => {
    const file = csv(
      `${HEADER},cf.serial_no,cf.power_kw,cf.airflow,cf.drive`,
      'CSV-A,EX-HALL,Export hall,location,,,,,,,,',
      'CSV-A,EX-PUMP,"Pump, main",equipment,EX-HALL,PUMP,HIGH,down,SN-1,7.5,,',
      'CSV-A,EX-FAN,=Fan,equipment,EX-HALL,FAN,,,,,1200,Belt',
    );
    expect((await importCsv(admin, file, false)).json().applied).toBe(true);
    await insertAsset(t.db, { site_id: siteB.id, code: 'EX-FOREIGN' });
  });

  test('the import columns, with cf.* of the exported types; formulas neutralised', async () => {
    const res = await get('/api/v1/assets?q=ex-&format=csv', technician);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="assets-20261115T090000Z.csv"',
    );
    const rows = parseCsv(res.body);
    expect(rows).toEqual([
      // cf.* columns: by type code (FAN, PUMP), then each type's field order.
      [
        ...HEADER.split(','),
        'cf.airflow',
        'cf.drive',
        'cf.serial_no',
        'cf.power_kw',
        'cf.installed_on',
      ],
      [
        'CSV-A',
        'EX-FAN',
        "'=Fan",
        'equipment',
        'EX-HALL',
        'FAN',
        '',
        'operational',
        '1200',
        'Belt',
        '',
        '',
        '',
      ],
      [
        'CSV-A',
        'EX-HALL',
        'Export hall',
        'location',
        '',
        '',
        '',
        'operational',
        '',
        '',
        '',
        '',
        '',
      ],
      [
        'CSV-A',
        'EX-PUMP',
        'Pump, main',
        'equipment',
        'EX-HALL',
        'PUMP',
        'HIGH',
        'down',
        '',
        '',
        'SN-1',
        '7.5',
        '',
      ],
    ]);
  });

  test('an export imports again unchanged', async () => {
    const exported = (await get('/api/v1/assets?q=ex-&format=csv', manager)).body;
    // The neutralising quote is part of the exported text; drop the formula row for this check.
    const lines = exported
      .replace(/^﻿/, '')
      .split('\r\n')
      .filter((l) => l && !l.includes('EX-FAN'));
    const res = await importCsv(manager, lines.join('\r\n'), true);
    expect(res.json()).toMatchObject({ errors: [], plan: { create: 0, update: 0, unchanged: 2 } });
  });

  test("JSON export: full records; only the user's sites; requesters cannot export", async () => {
    const res = await get('/api/v1/assets?q=ex-&format=json', manager);
    const codes = res.json().items.map((a: { code: string }) => a.code);
    expect(codes).toEqual(['EX-FAN', 'EX-HALL', 'EX-PUMP']);
    expect(res.json().items[2]).toMatchObject({ custom_fields: { serial_no: 'SN-1' } });
    // Admins export every site; the site A manager's export above had only site A.
    expect((await get(`/api/v1/assets?site_id=${siteB.id}&format=csv`, admin)).body).toContain(
      'EX-FOREIGN',
    );
    expect(
      (await get(`/api/v1/assets?site_id=${siteB.id}&format=csv`, manager)).body,
    ).not.toContain('EX-FOREIGN');
    expect((await get('/api/v1/assets?format=csv', requester)).statusCode).toBe(403);
  });
});
