import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { FieldDef } from '../../src/shared/domain/custom-fields.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertAssetType, insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

const SERIAL: FieldDef = { key: 'serial_no', label: 'Serial number', type: 'text', required: true };
const POWER: FieldDef = { key: 'power_kw', label: 'Power', type: 'number', required: false };

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let managerB: SignedIn;
let pumpType: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db);
  siteB = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  pumpType = await insertAssetType(t.db, { field_defs: JSON.stringify([SERIAL, POWER]) });
});
afterAll(() => t.close());

function req(
  method: 'GET' | 'POST' | 'PATCH',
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

/** Creates an asset through the API as `who` (default: the site A manager). */
async function create(body: Record<string, unknown>, who: SignedIn = manager) {
  return req('POST', '/api/v1/assets', who, { op_id: newId(), site_id: siteA.id, ...body });
}

describe('POST /api/v1/assets', () => {
  test('a manager creates a location tree with typed equipment; audited; op_id retry', async () => {
    const hall = (await create({ kind: 'location', code: 'c-hall', name: 'Hall C' })).json();
    expect(hall).toMatchObject({
      site_id: siteA.id,
      parent_id: null,
      kind: 'location',
      code: 'C-HALL',
      status: 'operational',
      criticality_id: null,
      custom_fields: {},
      version: 1,
      archived_at: null,
      created_at: NOW.toISOString(),
    });

    const body = {
      op_id: newId(),
      site_id: siteA.id,
      parent_id: hall.id,
      kind: 'equipment',
      code: 'C-P1',
      name: 'Feed pump',
      type_id: pumpType.id,
      custom_fields: { serial_no: ' SN-1 ', power_kw: null },
    };
    const res = await req('POST', '/api/v1/assets', manager, body);
    expect(res.statusCode).toBe(201);
    const pump = res.json();
    // Values are validated against the type and stored without empty ones (B-32).
    expect(pump).toMatchObject({ parent_id: hall.id, custom_fields: { serial_no: 'SN-1' } });
    const row = await t.db
      .selectFrom('assets')
      .select('search_text')
      .where('id', '=', pump.id)
      .executeTakeFirstOrThrow();
    expect(row.search_text).toBe('c-p1 feed pump sn-1');
    expect(await auditFor(pump.id)).toEqual([
      expect.objectContaining({
        action: 'asset.create',
        entity_type: 'asset',
        actor_id: manager.user.id,
        site_id: siteA.id,
        details: {
          code: 'C-P1',
          name: 'Feed pump',
          kind: 'equipment',
          parent_id: hall.id,
          type_id: pumpType.id,
          criticality_id: null,
          custom_fields: { serial_no: 'SN-1' },
        },
      }),
    ]);
    const retry = await req('POST', '/api/v1/assets', manager, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json().id).toBe(pump.id);
    expect(await auditFor(pump.id)).toHaveLength(1);
  });

  test('validates the body and the custom fields against the type', async () => {
    const bad = await req('POST', '/api/v1/assets', admin, { kind: 'shed', code: 'a.b', name: '' });
    expect(bad.statusCode).toBe(400);
    expect(issuePaths(bad.json())).toEqual(['code', 'kind', 'name', 'op_id', 'site_id']);

    const fields = await create({
      kind: 'equipment',
      code: 'V-FIELDS',
      name: 'Pump',
      type_id: pumpType.id,
      custom_fields: { power_kw: 'fast', colour: 'red' },
    });
    expect(fields.statusCode).toBe(400);
    expect(issuePaths(fields.json())).toEqual([
      'custom_fields',
      'custom_fields.power_kw',
      'custom_fields.serial_no',
    ]);
    // Without a type, no custom fields.
    const untyped = await create({
      kind: 'equipment',
      code: 'V-UNTYPED',
      name: 'Pump',
      custom_fields: { serial_no: 'SN' },
    });
    expect(issuePaths(untyped.json())).toEqual(['custom_fields']);
  });

  test('the type must exist and be active; the site must exist', async () => {
    const archived = await insertAssetType(t.db, { archived_at: NOW });
    for (const typeId of [archived.id, newId()]) {
      const res = await create({
        kind: 'equipment',
        code: `T-${typeId.slice(-6)}`,
        name: 'X',
        type_id: typeId,
      });
      expect(res.statusCode).toBe(400);
      expect(issuePaths(res.json())).toEqual(['type_id']);
    }
    const noSite = await req('POST', '/api/v1/assets', admin, {
      op_id: newId(),
      site_id: newId(),
      kind: 'location',
      code: 'NOWHERE',
      name: 'Nowhere',
    });
    expect(noSite.statusCode).toBe(400);
    expect(issuePaths(noSite.json())).toEqual(['site_id']);
  });

  test('hierarchy: same site, active parent, kind ordering (B-33)', async () => {
    const hallB = await insertAsset(t.db, { site_id: siteB.id, kind: 'location' });
    const otherSite = await create({
      kind: 'equipment',
      code: 'H-1',
      name: 'X',
      parent_id: hallB.id,
    });
    expect(otherSite.statusCode).toBe(400);
    expect(otherSite.json().error.details.issues).toEqual([
      { path: 'parent_id', message: 'must be in the same site' },
    ]);

    const gone = await insertAsset(t.db, { site_id: siteA.id, kind: 'location', archived_at: NOW });
    const archivedParent = await create({
      kind: 'equipment',
      code: 'H-2',
      name: 'X',
      parent_id: gone.id,
    });
    expect(issuePaths(archivedParent.json())).toEqual(['parent_id']);

    const unknown = await create({ kind: 'equipment', code: 'H-3', name: 'X', parent_id: newId() });
    expect(issuePaths(unknown.json())).toEqual(['parent_id']);

    const topComponent = await create({ kind: 'component', code: 'H-4', name: 'X' });
    expect(topComponent.json().error.details.issues).toEqual([
      { path: 'parent_id', message: 'a component must be under equipment or a component' },
    ]);
    const motor = await insertAsset(t.db, { site_id: siteA.id, kind: 'equipment' });
    const locationUnderEquipment = await create({
      kind: 'location',
      code: 'H-5',
      name: 'X',
      parent_id: motor.id,
    });
    expect(locationUnderEquipment.statusCode).toBe(400);
  });

  test('a duplicate code is 409 CODE_TAKEN, in any site, archived included (B-31)', async () => {
    await insertAsset(t.db, { site_id: siteB.id, code: 'DUP-1', archived_at: NOW });
    const res = await create({ kind: 'location', code: 'dup-1', name: 'Dup' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('CODE_TAKEN');
  });

  test('only admins and managers of the site create; signed out 401', async () => {
    const body = { kind: 'location', code: 'DENIED', name: 'Denied' };
    for (const who of [technician, requester]) {
      expect((await create(body, who)).statusCode).toBe(403);
    }
    // A manager of another site.
    expect((await create(body, managerB)).statusCode).toBe(403);
    expect((await req('POST', '/api/v1/assets', null, { ...body })).statusCode).toBe(401);
    expect((await create({ ...body, code: 'ADMIN-ANY' }, admin)).statusCode).toBe(201);
  });
});

describe('GET /api/v1/assets', () => {
  let tree: { hall: string; press: string; motor: string; rotor: string };

  beforeAll(async () => {
    const hall = await insertAsset(t.db, {
      site_id: siteA.id,
      kind: 'location',
      code: 'L-HALL',
      name: 'List hall',
      search_text: 'l-hall list hall',
    });
    const press = await insertAsset(t.db, {
      site_id: siteA.id,
      parent_id: hall.id,
      code: 'L-PRESS',
      name: 'List press',
      type_id: pumpType.id,
      custom_fields: JSON.stringify({ serial_no: 'PR-9' }),
      search_text: 'l-press list press pr-9',
    });
    const motor = await insertAsset(t.db, {
      site_id: siteA.id,
      parent_id: hall.id,
      code: 'L-MOTOR',
      name: 'List motor',
      search_text: 'l-motor list motor',
    });
    const rotor = await insertAsset(t.db, {
      site_id: siteA.id,
      parent_id: motor.id,
      kind: 'component',
      code: 'L-ROTOR',
      name: 'List rotor',
      search_text: 'l-rotor list rotor',
      archived_at: NOW,
    });
    await insertAsset(t.db, {
      site_id: siteB.id,
      code: 'L-FOREIGN',
      name: 'List foreign',
      search_text: 'l-foreign list foreign',
    });
    tree = { hall: hall.id, press: press.id, motor: motor.id, rotor: rotor.id };
  });

  function codes(res: { json: () => { items: { code: string }[] } }) {
    return res.json().items.map((a) => a.code);
  }

  test('search over code, name and custom fields; ordered by code; own sites only', async () => {
    const res = await req('GET', '/api/v1/assets?q=LIST', technician);
    expect(res.statusCode).toBe(200);
    expect(codes(res)).toEqual(['L-HALL', 'L-MOTOR', 'L-PRESS']);
    expect(res.json().total).toBe(3);
    expect(codes(await req('GET', '/api/v1/assets?q=pr-9', manager))).toEqual(['L-PRESS']);
    expect(codes(await req('GET', '/api/v1/assets?q=list&include_archived=true', manager))).toEqual(
      ['L-HALL', 'L-MOTOR', 'L-PRESS', 'L-ROTOR'],
    );
    expect(codes(await req('GET', '/api/v1/assets?q=list', admin))).toEqual([
      'L-FOREIGN',
      'L-HALL',
      'L-MOTOR',
      'L-PRESS',
    ]);
    expect(codes(await req('GET', '/api/v1/assets?q=list', managerB))).toEqual(['L-FOREIGN']);
    // Asking for a foreign site gives nothing, not an error.
    expect(codes(await req('GET', `/api/v1/assets?q=list&site_id=${siteB.id}`, manager))).toEqual(
      [],
    );
    // Wildcards are literal.
    expect(codes(await req('GET', '/api/v1/assets?q=%25', admin))).toEqual([]);
  });

  test('filters: parent (or the top level), kind, type, site; paging', async () => {
    expect(codes(await req('GET', `/api/v1/assets?parent_id=${tree.hall}`, manager))).toEqual([
      'L-MOTOR',
      'L-PRESS',
    ]);
    expect(
      codes(await req('GET', `/api/v1/assets?parent_id=none&q=list&site_id=${siteA.id}`, admin)),
    ).toEqual(['L-HALL']);
    expect(codes(await req('GET', '/api/v1/assets?kind=location&q=list', manager))).toEqual([
      'L-HALL',
    ]);
    expect(
      codes(await req('GET', `/api/v1/assets?type_id=${pumpType.id}&q=list`, manager)),
    ).toEqual(['L-PRESS']);
    const page = await req('GET', '/api/v1/assets?q=list&limit=1&offset=1', manager);
    expect(codes(page)).toEqual(['L-MOTOR']);
    expect(page.json().total).toBe(3);
  });

  test('requesters see code and name only', async () => {
    const res = await req('GET', '/api/v1/assets?q=l-press', requester);
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([
      { id: tree.press, site_id: siteA.id, code: 'L-PRESS', name: 'List press', kind: 'equipment' },
    ]);
    const one = await req('GET', `/api/v1/assets/${tree.press}`, requester);
    expect(one.json()).toEqual({
      id: tree.press,
      site_id: siteA.id,
      code: 'L-PRESS',
      name: 'List press',
      kind: 'equipment',
    });
  });

  test('GET one: full record for staff; another site or unknown is 404; signed out 401', async () => {
    const res = await req('GET', `/api/v1/assets/${tree.press}`, technician);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: tree.press,
      parent_id: tree.hall,
      type_id: pumpType.id,
      custom_fields: { serial_no: 'PR-9' },
    });
    expect((await req('GET', `/api/v1/assets/${tree.press}`, managerB)).statusCode).toBe(404);
    expect((await req('GET', `/api/v1/assets/${newId()}`, admin)).statusCode).toBe(404);
    expect((await req('GET', '/api/v1/assets', null)).statusCode).toBe(401);
  });

  test('staff lists say which assets have active children', async () => {
    const res = await req('GET', '/api/v1/assets?q=list&include_archived=true', manager);
    const flags = Object.fromEntries(
      res
        .json()
        .items.map((a: { code: string; has_children: boolean }) => [a.code, a.has_children]),
    );
    // The motor's only child is archived.
    expect(flags).toEqual({ 'L-HALL': true, 'L-MOTOR': false, 'L-PRESS': false, 'L-ROTOR': false });
  });

  test('GET one: ancestors from the top of the site down to the parent', async () => {
    const rotor = await req('GET', `/api/v1/assets/${tree.rotor}`, technician);
    expect(rotor.json()).toMatchObject({
      has_children: false,
      ancestors: [
        { id: tree.hall, code: 'L-HALL', name: 'List hall' },
        { id: tree.motor, code: 'L-MOTOR', name: 'List motor' },
      ],
    });
    const hall = await req('GET', `/api/v1/assets/${tree.hall}`, technician);
    expect(hall.json()).toMatchObject({ has_children: true, ancestors: [] });
    // Requesters keep the reduced record.
    const basic = await req('GET', `/api/v1/assets/${tree.rotor}`, requester);
    expect(Object.keys(basic.json()).sort()).toEqual(['code', 'id', 'kind', 'name', 'site_id']);
  });
});

describe('PATCH /api/v1/assets/:id', () => {
  test('edits fields with the current version; audited with the changes', async () => {
    const hall = await insertAsset(t.db, { site_id: siteA.id, kind: 'location' });
    const pump = (await create({ kind: 'equipment', code: 'E-P1', name: 'Pump' })).json();
    const res = await req('PATCH', `/api/v1/assets/${pump.id}`, manager, {
      version: 1,
      code: 'e-p1a',
      name: 'Feed pump',
      parent_id: hall.id,
      type_id: pumpType.id,
      custom_fields: { serial_no: 'SN-5', power_kw: 11 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      code: 'E-P1A',
      name: 'Feed pump',
      parent_id: hall.id,
      type_id: pumpType.id,
      custom_fields: { serial_no: 'SN-5', power_kw: 11 },
      version: 2,
      updated_at: NOW.toISOString(),
    });
    const [, update] = await auditFor(pump.id);
    expect(update).toMatchObject({
      action: 'asset.update',
      site_id: siteA.id,
      details: {
        changes: {
          code: { from: 'E-P1', to: 'E-P1A' },
          name: { from: 'Pump', to: 'Feed pump' },
          parent_id: { from: null, to: hall.id },
          type_id: { from: null, to: pumpType.id },
          custom_fields: { from: {}, to: { serial_no: 'SN-5', power_kw: 11 } },
        },
      },
    });
    const row = await t.db
      .selectFrom('assets')
      .select('search_text')
      .where('id', '=', pump.id)
      .executeTakeFirstOrThrow();
    expect(row.search_text).toBe('e-p1a feed pump sn-5 11');

    // Nothing changed: no new version, no audit event.
    const same = await req('PATCH', `/api/v1/assets/${pump.id}`, manager, {
      version: 2,
      name: 'Feed pump',
      custom_fields: { power_kw: 11, serial_no: 'SN-5' },
    });
    expect(same.json().version).toBe(2);
    expect(await auditFor(pump.id)).toHaveLength(2);
  });

  test('changing the type checks the stored values against the new type', async () => {
    const pump = await insertAsset(t.db, {
      site_id: siteA.id,
      type_id: pumpType.id,
      custom_fields: JSON.stringify({ serial_no: 'SN' }),
    });
    const res = await req('PATCH', `/api/v1/assets/${pump.id}`, admin, {
      version: 1,
      type_id: null,
    });
    expect(res.statusCode).toBe(400);
    expect(issuePaths(res.json())).toEqual(['custom_fields']);
    const cleared = await req('PATCH', `/api/v1/assets/${pump.id}`, admin, {
      version: 1,
      type_id: null,
      custom_fields: {},
    });
    expect(cleared.json()).toMatchObject({ type_id: null, custom_fields: {}, version: 2 });
  });

  test('an archived type may stay but not be newly chosen', async () => {
    const old = await insertAssetType(t.db);
    const pump = await insertAsset(t.db, { site_id: siteA.id, type_id: old.id });
    await t.db
      .updateTable('asset_types')
      .set({ archived_at: NOW })
      .where('id', '=', old.id)
      .execute();
    const rename = await req('PATCH', `/api/v1/assets/${pump.id}`, admin, {
      version: 1,
      name: 'Renamed',
      type_id: old.id,
    });
    expect(rename.statusCode).toBe(200);
    const other = await insertAsset(t.db, { site_id: siteA.id });
    const res = await req('PATCH', `/api/v1/assets/${other.id}`, admin, {
      version: 1,
      type_id: old.id,
    });
    expect(issuePaths(res.json())).toEqual(['type_id']);
  });

  test('moves: no cycles, kind ordering for the asset and its children', async () => {
    const hall = await insertAsset(t.db, { site_id: siteA.id, kind: 'location' });
    const line = await insertAsset(t.db, { site_id: siteA.id, parent_id: hall.id });
    const skid = await insertAsset(t.db, { site_id: siteA.id, parent_id: line.id });
    await insertAsset(t.db, { site_id: siteA.id, parent_id: skid.id, kind: 'component' });

    const underDescendant = await req('PATCH', `/api/v1/assets/${line.id}`, manager, {
      version: 1,
      parent_id: skid.id,
    });
    expect(underDescendant.json().error.details.issues).toEqual([
      { path: 'parent_id', message: 'cannot be the asset itself or one of its descendants' },
    ]);
    const underItself = await req('PATCH', `/api/v1/assets/${line.id}`, manager, {
      version: 1,
      parent_id: line.id,
    });
    expect(issuePaths(underItself.json())).toEqual(['parent_id']);

    // Under the hall, the line cannot become a component itself.
    const lineToComponent = await req('PATCH', `/api/v1/assets/${line.id}`, manager, {
      version: 1,
      kind: 'component',
    });
    expect(lineToComponent.json().error.details.issues).toEqual([
      { path: 'parent_id', message: 'a component must be under equipment or a component' },
    ]);
    // The skid could sit under the line as a component, but it holds a sub-unit (equipment).
    await insertAsset(t.db, { site_id: siteA.id, parent_id: skid.id });
    const skidToComponent = await req('PATCH', `/api/v1/assets/${skid.id}`, manager, {
      version: 1,
      kind: 'component',
    });
    expect(skidToComponent.json().error.details.issues).toEqual([
      { path: 'kind', message: 'its children cannot sit under this kind' },
    ]);

    // Moving the skid to the top level of the site works.
    const moved = await req('PATCH', `/api/v1/assets/${skid.id}`, manager, {
      version: 1,
      parent_id: null,
    });
    expect(moved.json()).toMatchObject({ parent_id: null, version: 2 });
  });

  test('stale version 409; another site 404; technician and requester 403', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id });
    await req('PATCH', `/api/v1/assets/${pump.id}`, admin, { version: 1, name: 'First' });
    const stale = await req('PATCH', `/api/v1/assets/${pump.id}`, manager, {
      version: 1,
      name: 'Second',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.details.current).toMatchObject({ name: 'First', version: 2 });
    expect(
      (await req('PATCH', `/api/v1/assets/${pump.id}`, managerB, { version: 2, name: 'X' }))
        .statusCode,
    ).toBe(404);
    for (const who of [technician, requester]) {
      expect(
        (await req('PATCH', `/api/v1/assets/${pump.id}`, who, { version: 2, name: 'X' }))
          .statusCode,
      ).toBe(403);
    }
    const dup = await insertAsset(t.db, { site_id: siteB.id });
    const taken = await req('PATCH', `/api/v1/assets/${pump.id}`, admin, {
      version: 2,
      code: dup.code,
    });
    expect(taken.json().error.code).toBe('CODE_TAKEN');
  });
});

describe('archive and restore /api/v1/assets/:id', () => {
  test('not while children are active; restore needs an active parent; audited', async () => {
    const hall = await insertAsset(t.db, { site_id: siteA.id, kind: 'location' });
    const pump = await insertAsset(t.db, { site_id: siteA.id, parent_id: hall.id });

    const blocked = await req('POST', `/api/v1/assets/${hall.id}/archive`, manager);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toMatchObject({
      code: 'HAS_ACTIVE_CHILDREN',
      details: { children: 1 },
    });

    expect((await req('POST', `/api/v1/assets/${pump.id}/archive`, manager)).json()).toMatchObject({
      archived_at: NOW.toISOString(),
      version: 2,
    });
    // Repeating changes nothing.
    expect((await req('POST', `/api/v1/assets/${pump.id}/archive`, manager)).json().version).toBe(
      2,
    );
    expect((await req('POST', `/api/v1/assets/${hall.id}/archive`, manager)).statusCode).toBe(200);

    const orphan = await req('POST', `/api/v1/assets/${pump.id}/restore`, manager);
    expect(orphan.statusCode).toBe(409);
    expect(orphan.json().error.code).toBe('PARENT_ARCHIVED');
    expect((await req('POST', `/api/v1/assets/${hall.id}/restore`, admin)).statusCode).toBe(200);
    expect((await req('POST', `/api/v1/assets/${pump.id}/restore`, admin)).json()).toMatchObject({
      archived_at: null,
      version: 3,
    });
    expect((await auditFor(pump.id)).map((e) => [e.action, e.site_id])).toEqual([
      ['asset.archive', siteA.id],
      ['asset.restore', siteA.id],
    ]);
  });

  test('another site 404; technician 403; unknown 404', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id });
    expect((await req('POST', `/api/v1/assets/${pump.id}/archive`, managerB)).statusCode).toBe(404);
    expect((await req('POST', `/api/v1/assets/${pump.id}/archive`, technician)).statusCode).toBe(
      403,
    );
    expect((await req('POST', `/api/v1/assets/${newId()}/restore`, admin)).statusCode).toBe(404);
  });
});
