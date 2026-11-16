// Parts catalog, stock per site and asset links (PRD INV-01, INV-02; DECISIONS B-61, B-62).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAsset,
  insertAssetPart,
  insertLookup,
  insertPart,
  insertPartStock,
  insertSite,
  insertStockMovement,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-17T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string; code: string };
let siteB: { id: string; code: string };
let pcs: { id: string; code: string; label: string };
let litres: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let managerB: SignedIn;
let technician: SignedIn;
let requester: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'PA' });
  siteB = await insertSite(t.db, { code: 'PB' });
  pcs = await insertLookup(t.db, { category: 'unit', code: 'PCS', label: 'Pieces' });
  litres = await insertLookup(t.db, { category: 'unit', code: 'LTR', label: 'Litres' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
});
afterAll(() => t.close());

function req(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  who: SignedIn | null,
  payload?: Record<string, unknown>,
) {
  return t.app.inject({
    method,
    url,
    headers: who ? who.headers : SAME_ORIGIN,
    ...(payload ? { payload } : {}),
  });
}

async function auditFor(entityId: string) {
  return t.db
    .selectFrom('audit_events')
    .selectAll()
    .where('entity_id', '=', entityId)
    .orderBy('occurred_at')
    .orderBy('id')
    .execute();
}

function issuePaths(body: { error: { details: { issues: { path: string }[] } } }): string[] {
  return body.error.details.issues.map((i) => i.path).sort();
}

async function part(code: string, name = `Part ${code}`) {
  return insertPart(t.db, { unit_id: pcs.id, code, name });
}

describe('GET /api/v1/parts', () => {
  test('staff search the catalog by code or name; ordered by code; archived hidden', async () => {
    await part('LS-BEARING', 'Search bearing 6204');
    await part('LS-SEAL', 'Search shaft seal');
    await insertPart(t.db, {
      unit_id: pcs.id,
      code: 'LS-OLD',
      name: 'Search old',
      archived_at: NOW,
    });
    for (const who of [admin, manager, technician]) {
      const res = await req('GET', '/api/v1/parts?q=search', who);
      expect(res.statusCode, who.user.role).toBe(200);
      expect(res.json().items.map((p: { code: string }) => p.code)).toEqual([
        'LS-BEARING',
        'LS-SEAL',
      ]);
      expect(res.json().total).toBe(2);
    }
    expect((await req('GET', '/api/v1/parts?q=ls-SEAL', technician)).json().total).toBe(1);
    expect((await req('GET', '/api/v1/parts?q=6204', technician)).json().total).toBe(1);
    const all = await req('GET', '/api/v1/parts?q=search&include_archived=true', technician);
    expect(all.json().total).toBe(3);
    // Wildcards in the search are literal.
    expect((await req('GET', '/api/v1/parts?q=%25', admin)).json().total).toBe(0);
    expect((await req('GET', '/api/v1/parts', requester)).statusCode).toBe(403);
    expect((await req('GET', '/api/v1/parts', null)).statusCode).toBe(401);
  });

  test('each part carries the stock of the user’s sites; site_id lists what a site stocks', async () => {
    const shared = await part('ST-SHARED');
    const onlyB = await part('ST-ONLYB');
    await insertPartStock(t.db, {
      part_id: shared.id,
      site_id: siteA.id,
      on_hand: 2,
      reorder_point: 2,
    });
    await insertPartStock(t.db, { part_id: shared.id, site_id: siteB.id, on_hand: 9 });
    await insertPartStock(t.db, { part_id: onlyB.id, site_id: siteB.id, on_hand: 1 });

    const byCode = async (who: SignedIn, query = '') => {
      const res = await req('GET', `/api/v1/parts?q=st-${query}`, who);
      expect(res.statusCode).toBe(200);
      return Object.fromEntries(
        res.json().items.map((p: { code: string; stock: unknown[] }) => [p.code, p.stock]),
      );
    };
    // The technician of site A sees the whole catalog but only site A's stock.
    expect(await byCode(technician)).toEqual({
      'ST-ONLYB': [],
      'ST-SHARED': [
        expect.objectContaining({
          site_id: siteA.id,
          site_code: 'PA',
          on_hand: 2,
          reorder_point: 2,
          is_low: true,
          low_since: null,
          version: 1,
        }),
      ],
    });
    const forAdmin = await byCode(admin);
    expect(forAdmin['ST-SHARED'].map((s: { site_code: string }) => s.site_code)).toEqual([
      'PA',
      'PB',
    ]);
    expect(forAdmin['ST-SHARED'][1]).toMatchObject({
      on_hand: 9,
      reorder_point: null,
      is_low: false,
    });

    // site_id: parts stocked in that site only, with that site's stock.
    const atB = await req('GET', `/api/v1/parts?q=st-&site_id=${siteB.id}`, admin);
    expect(
      atB
        .json()
        .items.map((p: { code: string; stock: { site_code: string }[] }) => [
          p.code,
          p.stock.map((s) => s.site_code),
        ]),
    ).toEqual([
      ['ST-ONLYB', ['PB']],
      ['ST-SHARED', ['PB']],
    ]);
    // A site the user does not belong to shows nothing.
    const foreign = await req('GET', `/api/v1/parts?q=st-&site_id=${siteB.id}`, technician);
    expect(foreign.json()).toEqual({ items: [], total: 0 });
  });
});

describe('GET /api/v1/parts/:id', () => {
  test('the part with its stock and linked assets of the user’s sites', async () => {
    const p = await part('GET-ONE', 'Detail part');
    const assetA = await insertAsset(t.db, { site_id: siteA.id, code: 'GET-ASSET-A' });
    const assetB = await insertAsset(t.db, { site_id: siteB.id, code: 'GET-ASSET-B' });
    await insertAssetPart(t.db, { asset_id: assetA.id, part_id: p.id });
    await insertAssetPart(t.db, { asset_id: assetB.id, part_id: p.id });
    await insertPartStock(t.db, { part_id: p.id, site_id: siteB.id });

    const res = await req('GET', `/api/v1/parts/${p.id}`, technician);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: p.id,
      code: 'GET-ONE',
      name: 'Detail part',
      unit_id: pcs.id,
      unit_code: 'PCS',
      unit_label: 'Pieces',
      version: 1,
      archived_at: null,
      stock: [],
      assets: [{ id: assetA.id, site_id: siteA.id, code: 'GET-ASSET-A', archived_at: null }],
    });
    const forAdmin = (await req('GET', `/api/v1/parts/${p.id}`, admin)).json();
    expect(forAdmin.assets.map((a: { code: string }) => a.code)).toEqual([
      'GET-ASSET-A',
      'GET-ASSET-B',
    ]);
    expect(forAdmin.stock).toHaveLength(1);

    expect((await req('GET', `/api/v1/parts/${newId()}`, admin)).statusCode).toBe(404);
    expect((await req('GET', `/api/v1/parts/${p.id}`, requester)).statusCode).toBe(403);
  });
});

describe('POST /api/v1/parts', () => {
  test('admins and managers create; the code is upper-cased; audited; retries return the part', async () => {
    const opId = newId();
    const body = { op_id: opId, code: 'new-filter', name: '  Air filter  ', unit_id: pcs.id };
    const res = await req('POST', '/api/v1/parts', manager, body);
    expect(res.statusCode).toBe(201);
    const created = res.json();
    expect(created).toMatchObject({
      code: 'NEW-FILTER',
      name: 'Air filter',
      unit_code: 'PCS',
      stock: [],
      version: 1,
    });
    const row = await t.db
      .selectFrom('parts')
      .selectAll()
      .where('id', '=', created.id)
      .executeTakeFirstOrThrow();
    expect(row.search_text).toBe('new-filter\nair filter');
    expect(row.created_at).toEqual(NOW);
    const events = await auditFor(created.id);
    expect(events).toMatchObject([
      {
        action: 'part.create',
        entity_type: 'part',
        actor_id: manager.user.id,
        site_id: null,
        details: { code: 'NEW-FILTER', name: 'Air filter', unit_id: pcs.id },
      },
    ]);

    // The same op_id again: the same part, nothing new.
    const retry = await req('POST', '/api/v1/parts', manager, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json().id).toBe(created.id);
    expect(await auditFor(created.id)).toHaveLength(1);

    // Another op_id with the same code, archived parts included.
    await insertPart(t.db, { unit_id: pcs.id, code: 'ARCHIVED-CODE', archived_at: NOW });
    for (const code of ['NEW-FILTER', 'archived-code']) {
      const taken = await req('POST', '/api/v1/parts', admin, { ...body, op_id: newId(), code });
      expect(taken.statusCode, code).toBe(409);
      expect(taken.json().error).toMatchObject({ code: 'CODE_TAKEN' });
    }
  });

  test('validation: code format, name, unit must be an active unit lookup', async () => {
    const bad = await req('POST', '/api/v1/parts', admin, {
      op_id: 'x',
      code: 'has space',
      name: ' ',
      unit_id: 'nope',
    });
    expect(bad.statusCode).toBe(400);
    expect(issuePaths(bad.json())).toEqual(['code', 'name', 'op_id', 'unit_id']);

    const criticality = await insertLookup(t.db, { category: 'criticality' });
    const archivedUnit = await insertLookup(t.db, { category: 'unit', archived_at: NOW });
    for (const unitId of [criticality.id, archivedUnit.id, newId()]) {
      const res = await req('POST', '/api/v1/parts', admin, {
        op_id: newId(),
        code: `UNIT-${unitId.slice(-6).toUpperCase()}`,
        name: 'Unit check',
        unit_id: unitId,
      });
      expect(res.statusCode).toBe(400);
      expect(issuePaths(res.json())).toEqual(['unit_id']);
    }
  });

  test('technicians and requesters may not create parts', async () => {
    for (const who of [technician, requester]) {
      const res = await req('POST', '/api/v1/parts', who, {
        op_id: newId(),
        code: 'DENIED',
        name: 'Denied',
        unit_id: pcs.id,
      });
      expect(res.statusCode, who.user.role).toBe(403);
    }
  });
});

describe('PATCH /api/v1/parts/:id', () => {
  test('edits name and unit with the current version; audited; stale version 409', async () => {
    const p = await part('EDIT-ME', 'Old name');
    const res = await req('PATCH', `/api/v1/parts/${p.id}`, manager, {
      version: 1,
      name: 'New name',
      unit_id: litres.id,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'New name', unit_code: 'LTR', version: 2 });
    const row = await t.db
      .selectFrom('parts')
      .select('search_text')
      .where('id', '=', p.id)
      .executeTakeFirstOrThrow();
    expect(row.search_text).toBe('edit-me\nnew name');
    expect((await auditFor(p.id)).map((e) => [e.action, e.details])).toEqual([
      [
        'part.update',
        {
          changes: {
            name: { from: 'Old name', to: 'New name' },
            unit_id: { from: pcs.id, to: litres.id },
          },
        },
      ],
    ]);

    const stale = await req('PATCH', `/api/v1/parts/${p.id}`, manager, { version: 1, name: 'X' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 2, name: 'New name' } },
    });

    // Nothing changes: no new version, no audit.
    const same = await req('PATCH', `/api/v1/parts/${p.id}`, manager, {
      version: 2,
      name: 'New name',
    });
    expect(same.json().version).toBe(2);
    expect(await auditFor(p.id)).toHaveLength(1);
  });

  test('the code cannot change; an empty edit is invalid; unknown part 404', async () => {
    const p = await part('FIXED-CODE');
    const res = await req('PATCH', `/api/v1/parts/${p.id}`, admin, { version: 1, code: 'OTHER' });
    expect(res.statusCode).toBe(400);
    expect((await req('PATCH', `/api/v1/parts/${p.id}`, admin, { version: 1 })).statusCode).toBe(
      400,
    );
    expect(
      (await req('PATCH', `/api/v1/parts/${newId()}`, admin, { version: 1, name: 'X' })).statusCode,
    ).toBe(404);
  });

  test('the unit is fixed once the part has stock movements', async () => {
    const p = await part('MOVED');
    await insertPartStock(t.db, { part_id: p.id, site_id: siteA.id });
    await insertStockMovement(t.db, {
      part_id: p.id,
      site_id: siteA.id,
      user_id: admin.user.id,
    });
    const res = await req('PATCH', `/api/v1/parts/${p.id}`, admin, {
      version: 1,
      unit_id: litres.id,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('UNIT_IN_USE');
    // The name can still change.
    const named = await req('PATCH', `/api/v1/parts/${p.id}`, admin, { version: 1, name: 'Moved' });
    expect(named.statusCode).toBe(200);
  });
});

describe('archive and restore', () => {
  test('archive hides the part; repeating changes nothing; both audited', async () => {
    const p = await part('ARCH-ME');
    const archived = await req('POST', `/api/v1/parts/${p.id}/archive`, manager);
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toMatchObject({ archived_at: NOW.toISOString(), version: 2 });
    expect((await req('POST', `/api/v1/parts/${p.id}/archive`, manager)).json().version).toBe(2);
    expect((await req('GET', '/api/v1/parts?q=arch-me', manager)).json().total).toBe(0);
    const restored = await req('POST', `/api/v1/parts/${p.id}/restore`, manager);
    expect(restored.json()).toMatchObject({ archived_at: null, version: 3 });
    expect((await auditFor(p.id)).map((e) => e.action)).toEqual(['part.archive', 'part.restore']);
    expect((await req('POST', `/api/v1/parts/${p.id}/archive`, technician)).statusCode).toBe(403);
  });
});

describe('PUT /api/v1/parts/:id/stock/:site_id', () => {
  test('stocks a part in a site, then changes its reorder point with the version', async () => {
    const p = await part('STOCK-ME');
    const url = `/api/v1/parts/${p.id}/stock/${siteA.id}`;
    const created = await req('PUT', url, manager, { reorder_point: 4.5 });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({
      site_id: siteA.id,
      site_code: 'PA',
      on_hand: 0,
      reorder_point: 4.5,
      is_low: true,
      version: 1,
    });
    const stockId = created.json().id;

    // Without the version once it exists: a conflict, with the current stock.
    const blind = await req('PUT', url, manager, { reorder_point: 1 });
    expect(blind.statusCode).toBe(409);
    expect(blind.json().error.details.current).toMatchObject({ id: stockId, version: 1 });

    const updated = await req('PUT', url, manager, { version: 1, reorder_point: 0 });
    expect(updated.json()).toMatchObject({ reorder_point: 0, is_low: true, version: 2 });
    // The same value again changes nothing.
    expect((await req('PUT', url, manager, { version: 2, reorder_point: 0 })).json().version).toBe(
      2,
    );

    expect((await auditFor(stockId)).map((e) => [e.action, e.site_id, e.details])).toEqual([
      ['part_stock.create', siteA.id, { part_id: p.id, part_code: 'STOCK-ME', reorder_point: 4.5 }],
      [
        'part_stock.update',
        siteA.id,
        {
          part_id: p.id,
          part_code: 'STOCK-ME',
          changes: { reorder_point: { from: 4.5, to: 0 } },
        },
      ],
    ]);
  });

  test('clearing the reorder point clears the low-stock crossing', async () => {
    const p = await part('STOCK-CLEAR');
    const stock = await insertPartStock(t.db, {
      part_id: p.id,
      site_id: siteA.id,
      reorder_point: 3,
      low_since: NOW,
    });
    const res = await req('PUT', `/api/v1/parts/${p.id}/stock/${siteA.id}`, admin, {
      version: 1,
      reorder_point: null,
    });
    expect(res.json()).toMatchObject({ reorder_point: null, low_since: null, is_low: false });
    const row = await t.db
      .selectFrom('part_stock')
      .select('low_since')
      .where('id', '=', stock.id)
      .executeTakeFirstOrThrow();
    expect(row.low_since).toBeNull();
  });

  test('a version for stock that does not exist is a conflict', async () => {
    const p = await part('STOCK-NONE');
    const res = await req('PUT', `/api/v1/parts/${p.id}/stock/${siteA.id}`, admin, {
      version: 3,
      reorder_point: 1,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: null },
    });
  });

  test('validation: quantity at least 0 with at most 3 decimals', async () => {
    const p = await part('STOCK-BAD');
    for (const reorder_point of [-1, 1.0001, '2']) {
      const res = await req('PUT', `/api/v1/parts/${p.id}/stock/${siteA.id}`, admin, {
        reorder_point,
      });
      expect(res.statusCode, String(reorder_point)).toBe(400);
      expect(issuePaths(res.json())).toEqual(['reorder_point']);
    }
  });

  test('archived parts take no stock; foreign or unknown sites 404; technicians 403', async () => {
    const p = await insertPart(t.db, { unit_id: pcs.id, code: 'STOCK-ARCH', archived_at: NOW });
    const archived = await req('PUT', `/api/v1/parts/${p.id}/stock/${siteA.id}`, admin, {
      reorder_point: 1,
    });
    expect(archived.statusCode).toBe(409);
    expect(archived.json().error.code).toBe('PART_ARCHIVED');

    const q = await part('STOCK-FOREIGN');
    for (const siteId of [siteB.id, newId()]) {
      const res = await req('PUT', `/api/v1/parts/${q.id}/stock/${siteId}`, manager, {
        reorder_point: 1,
      });
      expect(res.statusCode).toBe(404);
    }
    expect(
      (
        await req('PUT', `/api/v1/parts/${newId()}/stock/${siteA.id}`, manager, {
          reorder_point: 1,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await req('PUT', `/api/v1/parts/${q.id}/stock/${siteA.id}`, technician, {
          reorder_point: 1,
        })
      ).statusCode,
    ).toBe(403);
    expect(await t.db.selectFrom('part_stock').where('part_id', '=', q.id).execute()).toEqual([]);
  });
});

describe('asset parts', () => {
  test('managers link and unlink parts; repeating changes nothing; both audited', async () => {
    const asset = await insertAsset(t.db, { site_id: siteA.id });
    const pump = await part('LINK-SEAL', 'Pump seal');
    const stocked = await part('LINK-BEARING', 'Pump bearing');
    await insertPartStock(t.db, {
      part_id: stocked.id,
      site_id: siteA.id,
      on_hand: 1,
      reorder_point: 2,
    });
    await insertPartStock(t.db, { part_id: pump.id, site_id: siteB.id, on_hand: 5 });
    const url = (partId: string) => `/api/v1/assets/${asset.id}/parts/${partId}`;

    expect((await req('PUT', url(pump.id), manager, { linked: true })).statusCode).toBe(200);
    const res = await req('PUT', url(stocked.id), manager, { linked: true });
    // The asset's parts, with stock of the asset's site only.
    expect(res.json()).toEqual({
      total: 2,
      items: [
        expect.objectContaining({
          part_id: stocked.id,
          code: 'LINK-BEARING',
          unit_code: 'PCS',
          stock: expect.objectContaining({ site_code: 'PA', on_hand: 1, is_low: true }),
        }),
        expect.objectContaining({ part_id: pump.id, code: 'LINK-SEAL', stock: null }),
      ],
    });
    // Linking again changes nothing.
    await req('PUT', url(pump.id), manager, { linked: true });
    expect((await req('PUT', url(pump.id), manager, { linked: false })).json().total).toBe(1);
    await req('PUT', url(pump.id), manager, { linked: false });

    const events = await auditFor(asset.id);
    expect(events.map((e) => [e.action, e.site_id, e.details])).toEqual([
      ['asset.part_link', siteA.id, { part_id: pump.id, part_code: 'LINK-SEAL' }],
      ['asset.part_link', siteA.id, { part_id: stocked.id, part_code: 'LINK-BEARING' }],
      ['asset.part_unlink', siteA.id, { part_id: pump.id, part_code: 'LINK-SEAL' }],
    ]);

    // Staff of the site read them.
    const read = await req('GET', `/api/v1/assets/${asset.id}/parts`, technician);
    expect(read.statusCode).toBe(200);
    expect(read.json().items.map((p: { code: string }) => p.code)).toEqual(['LINK-BEARING']);
  });

  test('archived parts cannot be linked, but can be unlinked', async () => {
    const asset = await insertAsset(t.db, { site_id: siteA.id });
    const old = await insertPart(t.db, { unit_id: pcs.id, code: 'LINK-OLD', archived_at: NOW });
    const res = await req('PUT', `/api/v1/assets/${asset.id}/parts/${old.id}`, admin, {
      linked: true,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('PART_ARCHIVED');
    await insertAssetPart(t.db, { asset_id: asset.id, part_id: old.id });
    const unlinked = await req('PUT', `/api/v1/assets/${asset.id}/parts/${old.id}`, admin, {
      linked: false,
    });
    expect(unlinked.json().total).toBe(0);
  });

  test('foreign sites and unknown records 404; technicians may not link; bad body 400', async () => {
    const assetB = await insertAsset(t.db, { site_id: siteB.id });
    const p = await part('LINK-FOREIGN');
    expect((await req('GET', `/api/v1/assets/${assetB.id}/parts`, technician)).statusCode).toBe(
      404,
    );
    expect(
      (await req('PUT', `/api/v1/assets/${assetB.id}/parts/${p.id}`, manager, { linked: true }))
        .statusCode,
    ).toBe(404);
    // The manager of site B may.
    expect(
      (await req('PUT', `/api/v1/assets/${assetB.id}/parts/${p.id}`, managerB, { linked: true }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await req('PUT', `/api/v1/assets/${assetB.id}/parts/${newId()}`, managerB, {
          linked: true,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await req('PUT', `/api/v1/assets/${newId()}/parts/${p.id}`, admin, { linked: true }))
        .statusCode,
    ).toBe(404);

    const assetA = await insertAsset(t.db, { site_id: siteA.id });
    expect(
      (await req('PUT', `/api/v1/assets/${assetA.id}/parts/${p.id}`, technician, { linked: true }))
        .statusCode,
    ).toBe(403);
    expect((await req('GET', `/api/v1/assets/${assetA.id}/parts`, requester)).statusCode).toBe(403);
    const bad = await req('PUT', `/api/v1/assets/${assetA.id}/parts/${p.id}`, admin, {
      linked: 'yes',
    });
    expect(bad.statusCode).toBe(400);
  });
});
