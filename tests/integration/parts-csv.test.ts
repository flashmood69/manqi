// Parts and stock CSV import and export (PRD PLT-04, INV-01, INV-02; DECISIONS B-10, B-26,
// B-65). Exports have the import columns, so an export imports again unchanged.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { parseCsv } from '../../src/shared/csv.ts';
import { newId } from '../../src/shared/ids.ts';
import {
  insertLookup,
  insertPart,
  insertPartStock,
  insertSite,
  insertStockMovement,
  insertUser,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-20T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string; code: string };
let siteB: { id: string; code: string };
let pcs: { id: string; code: string };
let ltr: { id: string; code: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'CA' });
  siteB = await insertSite(t.db, { code: 'CB' });
  pcs = await insertLookup(t.db, { category: 'unit', code: 'CPCS' });
  ltr = await insertLookup(t.db, { category: 'unit', code: 'CLTR' });
  await insertLookup(t.db, { category: 'unit', code: 'COLD', archived_at: NOW });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
});
afterAll(() => t.close());

function importCsv(path: string, who: SignedIn | null, csv: string, dryRun = false) {
  return t.app.inject({
    method: 'POST',
    url: `/api/v1${path}`,
    headers: who ? who.headers : SAME_ORIGIN,
    payload: { csv, dry_run: dryRun },
  });
}

function get(url: string, who: SignedIn) {
  return t.app.inject({ method: 'GET', url: `/api/v1${url}`, headers: who.headers });
}

async function partByCode(code: string) {
  return t.db.selectFrom('parts').selectAll().where('code', '=', code).executeTakeFirst();
}

async function stockOf(partId: string, siteId: string) {
  return t.db
    .selectFrom('part_stock')
    .selectAll()
    .where('part_id', '=', partId)
    .where('site_id', '=', siteId)
    .executeTakeFirst();
}

async function ledgerOf(partId: string, siteId: string) {
  return t.db
    .selectFrom('stock_movements')
    .selectAll()
    .where('part_id', '=', partId)
    .where('site_id', '=', siteId)
    .orderBy('id')
    .execute();
}

describe('POST /api/v1/parts/import', () => {
  test('creates and updates parts by code; a dry run writes nothing; re-import is unchanged', async () => {
    await insertPart(t.db, { unit_id: pcs.id, code: 'CSV-SEAL', name: 'Old seal name' });
    const csv = 'Code;Name;Unit\ncsv-bearing;Bearing 6204;cpcs\nCSV-SEAL;Shaft seal;CPCS\n';

    const dry = await importCsv('/parts/import', manager, csv, true);
    expect(dry.statusCode).toBe(200);
    expect(dry.json()).toMatchObject({
      dry_run: true,
      applied: false,
      rows: 2,
      errors: [],
      plan: { create: 1, update: 1, unchanged: 0 },
    });
    expect(await partByCode('CSV-BEARING')).toBeUndefined();

    const res = await importCsv('/parts/import', manager, csv);
    expect(res.json()).toMatchObject({ applied: true, plan: { create: 1, update: 1 } });
    const bearing = await partByCode('CSV-BEARING');
    expect(bearing).toMatchObject({
      name: 'Bearing 6204',
      unit_id: pcs.id,
      search_text: 'csv-bearing\nbearing 6204',
      archived_at: null,
    });
    const seal = await partByCode('CSV-SEAL');
    expect(seal).toMatchObject({ name: 'Shaft seal', version: 2 });
    expect(seal?.search_text).toBe('csv-seal\nshaft seal');

    const audits = await t.db
      .selectFrom('audit_events')
      .select(['action', 'details'])
      .where('entity_id', 'in', [bearing?.id ?? '', seal?.id ?? ''])
      .orderBy('action')
      .execute();
    expect(audits).toEqual([
      {
        action: 'part.create',
        details: { code: 'CSV-BEARING', name: 'Bearing 6204', unit_id: pcs.id, via: 'import' },
      },
      {
        action: 'part.update',
        details: { changes: { name: { from: 'Old seal name', to: 'Shaft seal' } }, via: 'import' },
      },
    ]);

    const again = await importCsv('/parts/import', manager, csv);
    expect(again.json().plan).toEqual({ create: 0, update: 0, unchanged: 2 });
  });

  test('every problem is reported with its row; nothing is written', async () => {
    const moved = await insertPart(t.db, { unit_id: pcs.id, code: 'CSV-MOVED' });
    const user = await insertUser(t.db);
    await insertPartStock(t.db, { part_id: moved.id, site_id: siteA.id, on_hand: 1 });
    await insertStockMovement(t.db, { part_id: moved.id, site_id: siteA.id, user_id: user.id });
    const csv = [
      'code,name,unit',
      'CSV-NEW,New part,CPCS',
      'CSV-NOUNIT,No unit,NOPE',
      'CSV-OLDUNIT,Archived unit,COLD',
      'CSV-MOVED,Moved,CLTR',
      'CSV-NEW,Twice,CPCS',
      'bad code!,Bad,CPCS',
      'CSV-EMPTY,,CPCS',
    ].join('\n');
    const res = await importCsv('/parts/import', admin, csv);
    expect(res.statusCode).toBe(422);
    const report = res.json().error.details.report;
    expect(report.errors.map((e: { row: number; column: string }) => [e.row, e.column])).toEqual([
      [3, 'unit'],
      [4, 'unit'],
      [5, 'unit'],
      [6, 'code'],
      [7, 'code'],
      [8, 'name'],
    ]);
    expect(report.errors[2].message).toContain('stock movements');
    expect(await partByCode('CSV-NEW')).toBeUndefined();
    // The unit of a part with movements may stay as it is.
    const same = await importCsv('/parts/import', admin, 'code,name,unit\nCSV-MOVED,Moved,CPCS');
    expect(same.json().applied).toBe(true);
  });

  test('archived parts are updated and stay archived; only Admins and Managers import', async () => {
    await insertPart(t.db, { unit_id: pcs.id, code: 'CSV-ARCH', archived_at: NOW });
    const res = await importCsv('/parts/import', manager, 'code,name,unit\nCSV-ARCH,Renamed,CPCS');
    expect(res.json().plan.update).toBe(1);
    expect((await partByCode('CSV-ARCH'))?.archived_at).toEqual(NOW);
    const csv = 'code,name,unit\nCSV-X,X,CPCS';
    expect((await importCsv('/parts/import', technician, csv)).statusCode).toBe(403);
    expect((await importCsv('/parts/import', requester, csv)).statusCode).toBe(403);
    expect((await importCsv('/parts/import', null, csv)).statusCode).toBe(401);
  });
});

describe('GET /api/v1/parts?format=csv', () => {
  test('the export has the import columns and imports again unchanged', async () => {
    await insertPart(t.db, { unit_id: ltr.id, code: 'CSV-OIL', name: '=Oil, "15W"' });
    const res = await get('/parts?format=csv&q=csv-', technician);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="parts-/);
    const [header, ...rows] = parseCsv(res.body);
    expect(header).toEqual(['code', 'name', 'unit']);
    expect(rows).toContainEqual(['CSV-OIL', `'=Oil, "15W"`, 'CLTR']);
    // The formula guard is the export's; strip it before importing the file again.
    const back = await importCsv('/parts/import', manager, res.body.replace(`'=Oil`, '=Oil'));
    expect(back.json().plan).toMatchObject({ create: 0, update: 0 });

    const json = await get('/parts?format=json&q=csv-oil', technician);
    expect(json.json().items[0]).toMatchObject({ code: 'CSV-OIL', unit_code: 'CLTR' });
    expect((await get('/parts?format=csv', requester)).statusCode).toBe(403);
  });
});

describe('POST /api/v1/parts/stock/import', () => {
  test('stocks parts with a reorder point and a counted quantity; the ledger stays the truth', async () => {
    const part = await insertPart(t.db, { unit_id: pcs.id, code: 'STK-A' });
    const csv = 'site,part,reorder_point,on_hand\nCA,STK-A,5,3.5\n';
    const dry = await importCsv('/parts/stock/import', manager, csv, true);
    expect(dry.json().plan).toEqual({ create: 1, update: 0, unchanged: 0 });
    expect(await stockOf(part.id, siteA.id)).toBeUndefined();

    expect((await importCsv('/parts/stock/import', manager, csv)).json().applied).toBe(true);
    const stock = await stockOf(part.id, siteA.id);
    expect(stock).toMatchObject({ on_hand: 3.5, reorder_point: 5, low_since: NOW, version: 1 });
    const ledger = await ledgerOf(part.id, siteA.id);
    expect(ledger).toMatchObject([
      { movement_type: 'adjust', quantity: 3.5, reason: 'CSV import', op_id: null },
    ]);
    const audits = await t.db
      .selectFrom('audit_events')
      .select(['action', 'site_id'])
      .where('entity_id', 'in', [stock?.id ?? '', ledger[0]?.id ?? ''])
      .orderBy('action')
      .execute();
    expect(audits).toEqual([
      { action: 'part_stock.create', site_id: siteA.id },
      { action: 'stock.adjust', site_id: siteA.id },
    ]);

    // The same file again changes nothing; a new count adjusts by the difference.
    expect((await importCsv('/parts/stock/import', manager, csv)).json().plan.unchanged).toBe(1);
    await importCsv('/parts/stock/import', manager, 'site,part,on_hand\nCA,STK-A,10');
    const after = await stockOf(part.id, siteA.id);
    expect(after).toMatchObject({ on_hand: 10, reorder_point: 5, low_since: null, version: 1 });
    expect((await ledgerOf(part.id, siteA.id)).map((m) => m.quantity)).toEqual([3.5, 6.5]);

    // Left-out on_hand keeps the stock; an empty reorder point clears it, an empty on_hand keeps.
    await importCsv('/parts/stock/import', manager, 'site,part,reorder_point\nCA,STK-A,12');
    expect(await stockOf(part.id, siteA.id)).toMatchObject({
      on_hand: 10,
      reorder_point: 12,
      low_since: NOW,
      version: 2,
    });
    const cleared = await importCsv(
      '/parts/stock/import',
      manager,
      'site,part,reorder_point,on_hand\nCA,STK-A,,',
    );
    expect(cleared.json()).toMatchObject({ applied: true });
    expect(await stockOf(part.id, siteA.id)).toMatchObject({
      on_hand: 10,
      reorder_point: null,
      low_since: null,
    });
    expect(await ledgerOf(part.id, siteA.id)).toHaveLength(2);
  });

  test('rows of foreign sites, unknown codes, archived parts and bad numbers are refused', async () => {
    const active = await insertPart(t.db, { unit_id: pcs.id, code: 'STK-B' });
    const archived = await insertPart(t.db, { unit_id: pcs.id, code: 'STK-OLD', archived_at: NOW });
    await insertPartStock(t.db, { part_id: archived.id, site_id: siteA.id, reorder_point: 1 });
    const csv = [
      'site,part,reorder_point,on_hand',
      'CB,STK-B,1,1',
      'NOPE,STK-B,1,1',
      'CA,NOPE,1,1',
      'CA,STK-OLD,2,1',
      'CA,STK-B,-1,1',
      'CA,STK-B,1,1.0001',
      'CA,STK-B,x,1',
    ].join('\n');
    const res = await importCsv('/parts/stock/import', manager, csv);
    expect(res.statusCode).toBe(422);
    const errors = res.json().error.details.report.errors as Array<{
      row: number;
      column: string;
      message: string;
    }>;
    expect(errors.map((e) => [e.row, e.column])).toEqual([
      [2, 'site'],
      [3, 'site'],
      [4, 'part'],
      [5, 'part'],
      [6, 'reorder_point'],
      [7, 'on_hand'],
      [8, 'reorder_point'],
    ]);
    expect(errors[0]?.message).toBe('you do not manage the stock of this site');
    expect(await stockOf(active.id, siteB.id)).toBeUndefined();

    // An archived part's stock can still be counted, as long as its reorder point stays.
    const count = await importCsv(
      '/parts/stock/import',
      manager,
      'site,part,on_hand\nCA,STK-OLD,0',
    );
    expect(count.json().plan.unchanged).toBe(1);
    const write = await importCsv(
      '/parts/stock/import',
      manager,
      'site,part,on_hand\nCA,STK-OLD,2',
    );
    expect(write.json().applied).toBe(true);
    expect((await stockOf(archived.id, siteA.id))?.on_hand).toBe(2);

    // Admins import any site; technicians and requesters none.
    expect(
      (await importCsv('/parts/stock/import', admin, 'site,part\nCB,STK-B')).json().plan.create,
    ).toBe(1);
    expect(
      (await importCsv('/parts/stock/import', technician, 'site,part\nCA,STK-B')).statusCode,
    ).toBe(403);
  });
});

describe('stock exports', () => {
  test('GET /parts/stock exports the import columns of the user’s sites; it imports unchanged', async () => {
    const part = await insertPart(t.db, { unit_id: pcs.id, code: 'EXP-A' });
    await insertPartStock(t.db, {
      part_id: part.id,
      site_id: siteA.id,
      on_hand: 0,
      reorder_point: 2.5,
      low_since: NOW,
    });
    await insertPartStock(t.db, { part_id: part.id, site_id: siteB.id, on_hand: 0 });
    const res = await get('/parts/stock?format=csv', manager);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/filename="stock-/);
    const [header, ...rows] = parseCsv(res.body);
    expect(header).toEqual(['site', 'part', 'reorder_point', 'on_hand']);
    expect(rows).toContainEqual(['CA', 'EXP-A', '2.5', '0']);
    expect(rows.some((r) => r[0] === 'CB')).toBe(false);
    const back = await importCsv('/parts/stock/import', manager, res.body);
    expect(back.json().plan).toMatchObject({ create: 0, update: 0 });

    const list = await get(`/parts/stock?site_id=${siteA.id}&limit=500`, technician);
    expect(list.json().items.some((i: { code: string }) => i.code === 'EXP-A')).toBe(true);
    expect((await get('/parts/stock', requester)).statusCode).toBe(403);

    const low = await get('/parts/low-stock?format=csv', manager);
    const [lowHeader, ...lowRows] = parseCsv(low.body);
    expect(lowHeader).toEqual([
      'site',
      'part',
      'name',
      'unit',
      'on_hand',
      'reorder_point',
      'low_since',
    ]);
    expect(lowRows.find((r) => r[1] === 'EXP-A')).toEqual([
      'CA',
      'EXP-A',
      part.name,
      'CPCS',
      '0',
      '2.5',
      NOW.toISOString(),
    ]);
    const lowJson = await get('/parts/low-stock?format=json', manager);
    expect(lowJson.json().items.some((i: { code: string }) => i.code === 'EXP-A')).toBe(true);
  });

  test('archived parts are in the stock list only on request', async () => {
    const part = await insertPart(t.db, { unit_id: pcs.id, code: 'EXP-OLD', archived_at: NOW });
    await insertPartStock(t.db, { part_id: part.id, site_id: siteA.id });
    const codes = async (url: string) =>
      (await get(url, admin)).json().items.map((i: { code: string }) => i.code);
    expect(await codes('/parts/stock?limit=500')).not.toContain('EXP-OLD');
    expect(await codes('/parts/stock?limit=500&include_archived=true')).toContain('EXP-OLD');
    expect(newId()).toBeTruthy();
  });
});
