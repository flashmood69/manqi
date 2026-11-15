import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { FieldDef } from '../../src/shared/domain/custom-fields.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertAssetType, insertLookup, insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

const SERIAL: FieldDef = { key: 'serial_no', label: 'Serial number', type: 'text', required: true };
const MAKER: FieldDef = {
  key: 'maker',
  label: 'Manufacturer',
  type: 'select',
  required: false,
  options: ['ACME', 'Globex'],
};

let t: TestApp;
let siteId: string;
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let mechanical: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  const site = await insertSite(t.db);
  siteId = site.id;
  admin = await signedIn(t.db, 'admin');
  // Asset types are global (like lookups, A-24): a manager of any site manages them.
  manager = await signedIn(t.db, 'manager', [site.id]);
  technician = await signedIn(t.db, 'technician', [site.id]);
  requester = await signedIn(t.db, 'requester', [site.id]);
  mechanical = await insertLookup(t.db, { category: 'work_category', code: 'MECH' });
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

describe('GET /api/v1/asset-types', () => {
  test('every role reads; ordered by name; search by code or name; archived hidden', async () => {
    await insertAssetType(t.db, { code: 'LIST-MOTOR', name: 'List motor' });
    await insertAssetType(t.db, { code: 'LIST-BOILER', name: 'List boiler' });
    await insertAssetType(t.db, { code: 'LIST-OLD', name: 'List old', archived_at: NOW });
    for (const who of [admin, manager, technician, requester]) {
      const res = await req('GET', '/api/v1/asset-types?q=list', who);
      expect(res.statusCode, who.user.role).toBe(200);
      expect(res.json().items.map((a: { code: string }) => a.code)).toEqual([
        'LIST-BOILER',
        'LIST-MOTOR',
      ]);
      expect(res.json().total).toBe(2);
    }
    const all = await req('GET', '/api/v1/asset-types?q=LIST-&include_archived=true', requester);
    expect(all.json().total).toBe(3);
    // Wildcards in the search are literal.
    expect((await req('GET', '/api/v1/asset-types?q=%25', admin)).json().total).toBe(0);
    expect((await req('GET', '/api/v1/asset-types', null)).statusCode).toBe(401);
  });

  test('GET one; unknown is 404', async () => {
    const type = await insertAssetType(t.db, { field_defs: JSON.stringify([SERIAL]) });
    const res = await req('GET', `/api/v1/asset-types/${type.id}`, requester);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: type.id, field_defs: [SERIAL], version: 1 });
    expect((await req('GET', `/api/v1/asset-types/${newId()}`, admin)).statusCode).toBe(404);
  });

  test('CSV export with the default category code and the field definitions', async () => {
    await insertAssetType(t.db, {
      code: 'CSV-PUMP',
      name: 'CSV pump',
      field_defs: JSON.stringify([SERIAL]),
      default_work_category_id: mechanical.id,
    });
    const res = await req('GET', '/api/v1/asset-types?q=CSV-PUMP&format=csv', technician);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.body.replace(/^﻿/, '').trim().split(/\r?\n/);
    expect(lines[0]).toBe('code,name,default_work_category,field_defs,archived');
    expect(lines[1]).toBe(
      `CSV-PUMP,CSV pump,MECH,"${JSON.stringify([SERIAL]).replaceAll('"', '""')}",false`,
    );
  });
});

describe('POST /api/v1/asset-types', () => {
  test('admins and managers create; audited; op_id retry returns the same type', async () => {
    for (const [who, code] of [
      [admin, 'PUMP'],
      [manager, 'FAN'],
    ] as const) {
      const body = {
        op_id: newId(),
        code: code.toLowerCase(),
        name: `${code} type`,
        field_defs: [SERIAL, MAKER],
        default_work_category_id: mechanical.id,
      };
      const res = await req('POST', '/api/v1/asset-types', who, body);
      expect(res.statusCode).toBe(201);
      const type = res.json();
      expect(type).toMatchObject({
        code,
        name: `${code} type`,
        field_defs: [SERIAL, MAKER],
        default_work_category_id: mechanical.id,
        version: 1,
        archived_at: null,
        created_at: NOW.toISOString(),
      });
      expect(await auditFor(type.id)).toEqual([
        expect.objectContaining({
          action: 'asset_type.create',
          entity_type: 'asset_type',
          actor_id: who.user.id,
          site_id: null,
          details: {
            code,
            name: `${code} type`,
            field_defs: [SERIAL, MAKER],
            default_work_category_id: mechanical.id,
          },
        }),
      ]);
      const retry = await req('POST', '/api/v1/asset-types', who, body);
      expect(retry.json().id).toBe(type.id);
      expect(await auditFor(type.id)).toHaveLength(1);
    }
  });

  test('a duplicate code is 409 CODE_TAKEN, archived types included', async () => {
    await insertAssetType(t.db, { code: 'GONE', archived_at: NOW });
    const res = await req('POST', '/api/v1/asset-types', admin, {
      op_id: newId(),
      code: 'gone',
      name: 'Gone again',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('CODE_TAKEN');
  });

  test('validates the body, including field definitions', async () => {
    const res = await req('POST', '/api/v1/asset-types', admin, {
      code: 'a b',
      name: '',
      field_defs: [SERIAL, { ...MAKER, options: [] }, { ...SERIAL, label: 'Again' }],
    });
    expect(res.statusCode).toBe(400);
    expect(issuePaths(res.json())).toEqual([
      'code',
      'field_defs.1.options',
      'field_defs.2.key',
      'name',
      'op_id',
    ]);
  });

  test('the default category must be an active work category', async () => {
    const criticality = await insertLookup(t.db, { category: 'criticality' });
    const archived = await insertLookup(t.db, { category: 'work_category', archived_at: NOW });
    for (const id of [criticality.id, archived.id, newId()]) {
      const res = await req('POST', '/api/v1/asset-types', admin, {
        op_id: newId(),
        code: `BAD-${id.slice(-6)}`,
        name: 'Bad category',
        default_work_category_id: id,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
      expect(issuePaths(res.json())).toEqual(['default_work_category_id']);
    }
  });

  test('technicians and requesters cannot create; signed out is 401', async () => {
    const body = { op_id: newId(), code: 'NOPE', name: 'Nope' };
    for (const who of [technician, requester]) {
      expect((await req('POST', '/api/v1/asset-types', who, body)).statusCode).toBe(403);
    }
    expect((await req('POST', '/api/v1/asset-types', null, body)).statusCode).toBe(401);
  });
});

describe('PATCH /api/v1/asset-types/:id', () => {
  test('name, fields and default category change with the current version; audited', async () => {
    const type = await insertAssetType(t.db, { field_defs: JSON.stringify([SERIAL]) });
    const fields = [{ ...SERIAL, label: 'Serial', required: false }, MAKER];
    const res = await req('PATCH', `/api/v1/asset-types/${type.id}`, manager, {
      version: 1,
      name: 'Renamed',
      field_defs: fields,
      default_work_category_id: mechanical.id,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: 'Renamed',
      field_defs: fields,
      default_work_category_id: mechanical.id,
      version: 2,
    });
    const [event] = await auditFor(type.id);
    expect(event).toMatchObject({
      action: 'asset_type.update',
      details: {
        changes: {
          name: { from: type.name, to: 'Renamed' },
          field_defs: { from: [SERIAL], to: fields },
          default_work_category_id: { from: null, to: mechanical.id },
        },
      },
    });

    // Clearing the default category; an unchanged value writes nothing.
    const cleared = await req('PATCH', `/api/v1/asset-types/${type.id}`, manager, {
      version: 2,
      default_work_category_id: null,
    });
    expect(cleared.json()).toMatchObject({ default_work_category_id: null, version: 3 });
    const same = await req('PATCH', `/api/v1/asset-types/${type.id}`, manager, {
      version: 3,
      name: 'Renamed',
      field_defs: fields,
    });
    expect(same.json().version).toBe(3);
    expect(await auditFor(type.id)).toHaveLength(2);
  });

  test('an archived default category may stay but not be newly chosen', async () => {
    const category = await insertLookup(t.db, { category: 'work_category' });
    const type = await insertAssetType(t.db, { default_work_category_id: category.id });
    await t.db
      .updateTable('lookups')
      .set({ archived_at: NOW })
      .where('id', '=', category.id)
      .execute();
    const rename = await req('PATCH', `/api/v1/asset-types/${type.id}`, admin, {
      version: 1,
      name: 'Still fine',
      default_work_category_id: category.id,
    });
    expect(rename.statusCode).toBe(200);
    const other = await insertAssetType(t.db);
    const res = await req('PATCH', `/api/v1/asset-types/${other.id}`, admin, {
      version: 1,
      default_work_category_id: category.id,
    });
    expect(res.statusCode).toBe(400);
    expect(issuePaths(res.json())).toEqual(['default_work_category_id']);
  });

  test("a field's type cannot change once saved (B-32)", async () => {
    const type = await insertAssetType(t.db, { field_defs: JSON.stringify([MAKER, SERIAL]) });
    const res = await req('PATCH', `/api/v1/asset-types/${type.id}`, admin, {
      version: 1,
      field_defs: [MAKER, { ...SERIAL, type: 'number' }],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
    expect(issuePaths(res.json())).toEqual(['field_defs.1.type']);
  });

  test('a field or option still used by an asset cannot be removed (B-32)', async () => {
    const type = await insertAssetType(t.db, { field_defs: JSON.stringify([SERIAL, MAKER]) });
    // Archived assets count too: their values are history.
    await insertAsset(t.db, {
      site_id: siteId,
      type_id: type.id,
      custom_fields: JSON.stringify({ serial_no: 'SN-1', maker: 'Globex' }),
      archived_at: NOW,
    });
    // The same values on an asset of another type do not matter.
    const other = await insertAssetType(t.db, { field_defs: JSON.stringify([SERIAL, MAKER]) });
    await insertAsset(t.db, {
      site_id: siteId,
      type_id: other.id,
      custom_fields: JSON.stringify({ serial_no: 'SN-2', maker: 'ACME' }),
    });

    const removeField = await req('PATCH', `/api/v1/asset-types/${type.id}`, admin, {
      version: 1,
      field_defs: [MAKER],
    });
    expect(removeField.statusCode).toBe(409);
    expect(removeField.json().error).toMatchObject({
      code: 'FIELD_IN_USE',
      details: { fields: ['serial_no'], options: [] },
    });
    const removeOption = await req('PATCH', `/api/v1/asset-types/${type.id}`, admin, {
      version: 1,
      field_defs: [SERIAL, { ...MAKER, options: ['ACME'] }],
    });
    expect(removeOption.statusCode).toBe(409);
    expect(removeOption.json().error.details).toEqual({
      fields: [],
      options: [{ key: 'maker', option: 'Globex' }],
    });

    // Unused options and fields can go.
    const ok = await req('PATCH', `/api/v1/asset-types/${type.id}`, admin, {
      version: 1,
      field_defs: [SERIAL, { ...MAKER, options: ['Globex'] }],
    });
    expect(ok.statusCode).toBe(200);
    const okOther = await req('PATCH', `/api/v1/asset-types/${other.id}`, admin, {
      version: 1,
      field_defs: [SERIAL, { ...MAKER, options: ['ACME'] }],
    });
    expect(okOther.statusCode).toBe(200);
  });

  test('the code cannot be changed; stale version 409; unknown 404; technician 403', async () => {
    const type = await insertAssetType(t.db);
    const code = await req('PATCH', `/api/v1/asset-types/${type.id}`, admin, {
      version: 1,
      code: 'NEW',
    });
    expect(code.statusCode).toBe(400);
    await req('PATCH', `/api/v1/asset-types/${type.id}`, admin, { version: 1, name: 'First' });
    const stale = await req('PATCH', `/api/v1/asset-types/${type.id}`, manager, {
      version: 1,
      name: 'Second',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
    expect(stale.json().error.details.current).toMatchObject({ name: 'First', version: 2 });
    expect(
      (await req('PATCH', `/api/v1/asset-types/${newId()}`, admin, { version: 1, name: 'X' }))
        .statusCode,
    ).toBe(404);
    for (const who of [technician, requester]) {
      expect(
        (await req('PATCH', `/api/v1/asset-types/${type.id}`, who, { version: 2, name: 'X' }))
          .statusCode,
      ).toBe(403);
    }
  });
});

describe('archive and restore /api/v1/asset-types/:id', () => {
  test('idempotent and audited once per change', async () => {
    const type = await insertAssetType(t.db);
    expect(
      (await req('POST', `/api/v1/asset-types/${type.id}/archive`, manager)).json(),
    ).toMatchObject({ archived_at: NOW.toISOString(), version: 2 });
    expect(
      (await req('POST', `/api/v1/asset-types/${type.id}/archive`, manager)).json().version,
    ).toBe(2);
    expect(
      (await req('POST', `/api/v1/asset-types/${type.id}/restore`, admin)).json(),
    ).toMatchObject({ archived_at: null, version: 3 });
    expect((await auditFor(type.id)).map((e) => e.action)).toEqual([
      'asset_type.archive',
      'asset_type.restore',
    ]);
    for (const who of [technician, requester]) {
      expect((await req('POST', `/api/v1/asset-types/${type.id}/archive`, who)).statusCode).toBe(
        403,
      );
    }
    expect((await req('POST', `/api/v1/asset-types/${newId()}/restore`, admin)).statusCode).toBe(
      404,
    );
  });
});
