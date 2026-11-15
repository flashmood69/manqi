import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { verifyPassword } from '../../src/server/modules/auth/service.ts';
import { parseCsv } from '../../src/shared/csv.ts';
import { IMPORT_MAX_ROWS } from '../../src/shared/schemas/import.ts';
import { insertLookup, insertSite, insertUser, insertUserSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

let t: TestApp;
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let siteA: { id: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'ALPHA', name: 'Alpha plant', time_zone: 'Europe/Rome' });
  admin = await signedIn(t.db, 'admin', [], { name: 'Ada Admin' });
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
});
afterAll(() => t.close());

function post(url: string, who: SignedIn | null, csv: string, dryRun: boolean) {
  return t.app.inject({
    method: 'POST',
    url,
    headers: who ? who.headers : SAME_ORIGIN,
    payload: { csv, dry_run: dryRun },
  });
}

function get(url: string, who: SignedIn) {
  return t.app.inject({ method: 'GET', url, headers: who.headers });
}

async function siteCount() {
  return (await t.db.selectFrom('sites').select('id').execute()).length;
}

describe('only admins import', () => {
  test('managers, technicians and requesters 403; signed out 401; nothing written', async () => {
    const before = await siteCount();
    for (const url of ['/api/v1/sites/import', '/api/v1/users/import']) {
      for (const who of [manager, technician, requester]) {
        expect((await post(url, who, 'code,name,time_zone\nX,X,UTC', false)).statusCode).toBe(403);
      }
      expect((await post(url, null, 'code,name,time_zone\nX,X,UTC', false)).statusCode).toBe(401);
    }
    expect(await siteCount()).toBe(before);
  });
});

describe('sites import', () => {
  test('a dry run reports the plan and writes nothing', async () => {
    const before = await siteCount();
    const res = await post(
      '/api/v1/sites/import',
      admin,
      'code,name,time_zone\nbravo,Bravo plant,UTC\nALPHA,Alpha plant,Europe/Rome\nALPHA-2,Alpha 2,UTC',
      true,
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      dry_run: true,
      applied: false,
      rows: 3,
      errors: [],
      plan: { create: 2, update: 0, unchanged: 1 },
    });
    expect(await siteCount()).toBe(before);
  });

  test('one bad row: every problem reported with row and column; applying writes nothing', async () => {
    const before = await siteCount();
    const csv = [
      'code,name,time_zone',
      'CHARLIE,Charlie,UTC',
      'bad code,,Mars/Olympus',
      'CHARLIE,Charlie again,UTC',
    ].join('\n');
    const dry = (await post('/api/v1/sites/import', admin, csv, true)).json();
    expect(dry.errors).toEqual([
      { row: 3, column: 'code', message: expect.any(String) },
      { row: 3, column: 'name', message: 'is required' },
      { row: 3, column: 'time_zone', message: expect.stringContaining('IANA') },
      { row: 4, column: 'code', message: 'the same code as row 2' },
    ]);
    const apply = await post('/api/v1/sites/import', admin, csv, false);
    expect(apply.statusCode).toBe(422);
    expect(apply.json().error.code).toBe('IMPORT_INVALID');
    expect(apply.json().error.details.report.errors).toHaveLength(4);
    expect(await siteCount()).toBe(before);
  });

  test('a valid file imports atomically: creates and updates, each audited via import', async () => {
    const csv = 'code,name,time_zone\nDELTA,Delta plant,UTC\nALPHA,Alpha renamed,Europe/Rome';
    const res = await post('/api/v1/sites/import', admin, csv, false);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      applied: true,
      plan: { create: 1, update: 1, unchanged: 0 },
    });

    const delta = await t.db
      .selectFrom('sites')
      .selectAll()
      .where('code', '=', 'DELTA')
      .executeTakeFirstOrThrow();
    expect(delta).toMatchObject({ name: 'Delta plant', time_zone: 'UTC', created_at: NOW });
    const alpha = await t.db
      .selectFrom('sites')
      .selectAll()
      .where('id', '=', siteA.id)
      .executeTakeFirstOrThrow();
    expect(alpha).toMatchObject({ name: 'Alpha renamed', version: 2 });

    const events = await t.db
      .selectFrom('audit_events')
      .selectAll()
      .where('entity_id', 'in', [delta.id, siteA.id])
      .orderBy('action')
      .execute();
    expect(events.map((e) => [e.action, e.details])).toEqual([
      ['site.create', { code: 'DELTA', name: 'Delta plant', time_zone: 'UTC', via: 'import' }],
      [
        'site.update',
        { changes: { name: { from: 'Alpha plant', to: 'Alpha renamed' } }, via: 'import' },
      ],
    ]);

    // Importing the same file again changes nothing.
    const again = (await post('/api/v1/sites/import', admin, csv, false)).json();
    expect(again.plan).toEqual({ create: 0, update: 0, unchanged: 2 });
  });

  test('semicolons, a BOM, CRLF and header case are fine', async () => {
    const csv = '﻿Code;Name;Time_Zone\r\nECHO;Echo plant;UTC\r\n';
    const res = (await post('/api/v1/sites/import', admin, csv, true)).json();
    expect(res).toMatchObject({ rows: 1, errors: [], plan: { create: 1 } });
  });

  test('file-level problems: empty, header only, unknown/missing/twice columns, broken CSV, extra cells', async () => {
    const cases: Array<[string, Array<{ row: number; column: string | null }>]> = [
      ['', [{ row: 1, column: null }]],
      ['code,name,time_zone', [{ row: 1, column: null }]],
      [
        'code,name,zone\nA,A,UTC',
        [
          { row: 1, column: 'zone' },
          { row: 1, column: 'time_zone' },
        ],
      ],
      ['code,name,name,time_zone\nA,A,A,UTC', [{ row: 1, column: 'name' }]],
      ['code,name,time_zone\n"A,A,UTC', [{ row: 2, column: null }]],
      ['code,name,time_zone\nA,A,UTC,extra', [{ row: 2, column: null }]],
    ];
    for (const [csv, expected] of cases) {
      const res = (await post('/api/v1/sites/import', admin, csv, true)).json();
      expect(
        res.errors.map((e: { row: number; column: string | null }) => ({
          row: e.row,
          column: e.column,
        })),
        JSON.stringify(csv),
      ).toEqual(expected);
    }
  });

  test('limits: too many rows is reported; the request itself must be valid', async () => {
    const big = [
      'code,name,time_zone',
      ...Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, i) => `S${i},S,UTC`),
    ];
    const res = (await post('/api/v1/sites/import', admin, big.join('\n'), true)).json();
    expect(res.errors[0].message).toContain(`at most ${IMPORT_MAX_ROWS}`);
    const noFlag = await t.app.inject({
      method: 'POST',
      url: '/api/v1/sites/import',
      headers: admin.headers,
      payload: { csv: 'x' },
    });
    expect(noFlag.statusCode).toBe(400);
  });
});

describe('users import', () => {
  test('creates users with sites and one-time temporary passwords; updates existing ones', async () => {
    const bravo = await insertSite(t.db, { code: 'GOLF' });
    const existing = await insertUser(t.db, {
      email: 'old@example.test',
      name: 'Old Name',
      role: 'technician',
    });
    await insertUserSite(t.db, { user_id: existing.id, site_id: siteA.id });

    const csv = [
      'email,name,role,sites',
      'New.Tech@Example.test,New Tech,Technician,ALPHA|golf',
      'new.admin@example.test,New Admin,admin,',
      'old@example.test,Old Renamed,manager,GOLF',
    ].join('\n');
    const dry = (await post('/api/v1/users/import', admin, csv, true)).json();
    expect(dry).toMatchObject({
      errors: [],
      plan: { create: 2, update: 1, unchanged: 0 },
      passwords: [],
    });

    const res = await post('/api/v1/users/import', admin, csv, false);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json();
    expect(body.applied).toBe(true);
    expect(body.passwords.map((p: { email: string }) => p.email).sort()).toEqual([
      'new.admin@example.test',
      'new.tech@example.test',
    ]);

    const tech = await t.db
      .selectFrom('users')
      .selectAll()
      .where('email', '=', 'new.tech@example.test')
      .executeTakeFirstOrThrow();
    expect(tech).toMatchObject({
      name: 'New Tech',
      role: 'technician',
      is_password_temporary: true,
    });
    const techPassword = body.passwords.find(
      (p: { email: string }) => p.email === 'new.tech@example.test',
    );
    expect(techPassword.temporary_password).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{16}$/);
    expect(await verifyPassword(techPassword.temporary_password, tech.password_hash)).toBe(true);
    const techSites = await t.db
      .selectFrom('user_sites')
      .select('site_id')
      .where('user_id', '=', tech.id)
      .execute();
    expect(techSites.map((s) => s.site_id).sort()).toEqual([siteA.id, bravo.id].sort());

    const updated = await t.db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', existing.id)
      .executeTakeFirstOrThrow();
    expect(updated).toMatchObject({
      name: 'Old Renamed',
      role: 'manager',
      is_password_temporary: false,
    });
    expect(updated.password_hash).toBe(existing.password_hash);

    const events = await t.db
      .selectFrom('audit_events')
      .selectAll()
      .where('entity_id', 'in', [tech.id, existing.id])
      .execute();
    expect(events.every((e) => (e.details as { via?: string }).via === 'import')).toBe(true);
    expect(JSON.stringify(events)).not.toContain(techPassword.temporary_password);

    // Re-importing: unchanged, and no new passwords.
    const again = (await post('/api/v1/users/import', admin, csv, false)).json();
    expect(again).toMatchObject({ plan: { create: 0, update: 0, unchanged: 3 }, passwords: [] });
  });

  test('row checks: unknown or archived site, admin with sites, bad role and email', async () => {
    await insertSite(t.db, { code: 'OLD', archived_at: NOW });
    const csv = [
      'email,name,role,sites',
      'a@example.test,A,technician,NOPE',
      'b@example.test,B,technician,OLD',
      'c@example.test,C,admin,ALPHA',
      'd@example.test,D,owner,',
      'not-an-email,E,technician,',
    ].join('\n');
    const res = (await post('/api/v1/users/import', admin, csv, true)).json();
    expect(res.errors.map((e: { row: number; column: string }) => [e.row, e.column])).toEqual([
      [2, 'sites'],
      [3, 'sites'],
      [4, 'sites'],
      [5, 'role'],
      [6, 'email'],
    ]);
  });

  test('B-22: an admin cannot change their own role; demoting another admin is fine', async () => {
    // The importing admin stays enabled and cannot demote themselves, so an import can never
    // remove the last admin; the LAST_ADMIN check (shared with the API) only guards races.
    const self = (
      await post(
        '/api/v1/users/import',
        admin,
        `email,name,role,sites\n${admin.user.email},Ada,manager,ALPHA`,
        true,
      )
    ).json();
    expect(self.errors).toEqual([
      { row: 2, column: 'role', message: 'you cannot change your own role' },
    ]);

    const other = await insertUser(t.db, { role: 'admin', email: 'other.admin@example.test' });
    const demote = (
      await post(
        '/api/v1/users/import',
        admin,
        `email,name,role,sites\n${other.email},Other,manager,ALPHA`,
        true,
      )
    ).json();
    expect(demote).toMatchObject({ errors: [], plan: { update: 1 } });
  });
});

describe('exports (B-10)', () => {
  test('sites CSV has exactly the import columns and round-trips; JSON has everything', async () => {
    const csv = await get('/api/v1/sites?format=csv', admin);
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csv.headers['content-disposition']).toBe(
      'attachment; filename="sites-20261115T090000Z.csv"',
    );
    const rows = parseCsv(csv.body);
    expect(rows[0]).toEqual(['code', 'name', 'time_zone']);
    expect(rows).toContainEqual(['ALPHA', 'Alpha renamed', 'Europe/Rome']);

    const roundTrip = (await post('/api/v1/sites/import', admin, csv.body, true)).json();
    expect(roundTrip.errors).toEqual([]);
    expect(roundTrip.plan.create + roundTrip.plan.update).toBe(0);

    const json = await get('/api/v1/sites?format=json', admin);
    expect(json.headers['content-disposition']).toBe(
      'attachment; filename="sites-20261115T090000Z.json"',
    );
    expect(JSON.parse(json.body).items[0]).toHaveProperty('version');
  });

  test('exports keep the list permissions: a manager exports only their sites', async () => {
    const rows = parseCsv((await get('/api/v1/sites?format=csv', manager)).body);
    expect(rows.slice(1).map((r) => r[0])).toEqual(['ALPHA']);
    expect((await get('/api/v1/users?format=csv', manager)).statusCode).toBe(403);
  });

  test('users CSV uses site codes and round-trips', async () => {
    const res = await get('/api/v1/users?format=csv&status=all', admin);
    const rows = parseCsv(res.body);
    expect(rows[0]).toEqual(['email', 'name', 'role', 'sites']);
    const tech = rows.find((r) => r[0] === 'new.tech@example.test');
    expect(tech?.[3]?.split('|').sort()).toEqual(['ALPHA', 'GOLF']);
    const roundTrip = (await post('/api/v1/users/import', admin, res.body, true)).json();
    expect(roundTrip.errors).toEqual([]);
    expect(roundTrip.plan.create + roundTrip.plan.update).toBe(0);
  });

  test('lookups CSV and JSON for every signed-in role; audit JSON export', async () => {
    await insertLookup(t.db, { category: 'unit', code: 'PCS', label: 'Pieces', sort_order: 2 });
    const rows = parseCsv((await get('/api/v1/lookups?format=csv&category=unit', technician)).body);
    expect(rows).toEqual([
      ['category', 'code', 'label', 'sort_order', 'archived'],
      ['unit', 'PCS', 'Pieces', '2', 'false'],
    ]);
    const audit = await get('/api/v1/audit-events?format=json&action=site.create', admin);
    expect(audit.headers['content-disposition']).toBe(
      'attachment; filename="audit-events-20261115T090000Z.json"',
    );
    const body = JSON.parse(audit.body);
    expect(body.truncated).toBe(false);
    expect(body.items.every((e: { action: string }) => e.action === 'site.create')).toBe(true);
  });
});
