import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertPmSchedule, insertPmTemplate, insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-16T09:00:00.000Z');

const SEAL = { label: 'Check the seal', is_required: true };
const GREASE = { label: 'Grease the bearing', is_required: false };

let t: TestApp;
let siteId: string;
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  const site = await insertSite(t.db);
  siteId = site.id;
  admin = await signedIn(t.db, 'admin');
  // Templates are global (B-55): a manager of any site manages them.
  manager = await signedIn(t.db, 'manager', [site.id]);
  technician = await signedIn(t.db, 'technician', [site.id]);
  requester = await signedIn(t.db, 'requester', [site.id]);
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

describe('GET /api/v1/pm-templates', () => {
  test('staff read; ordered by name; search by name; archived hidden; requesters 403', async () => {
    await insertPmTemplate(t.db, { name: 'List weekly' });
    await insertPmTemplate(t.db, { name: 'List annual' });
    await insertPmTemplate(t.db, { name: 'List old', archived_at: NOW });
    for (const who of [admin, manager, technician]) {
      const res = await req('GET', '/api/v1/pm-templates?q=list', who);
      expect(res.statusCode, who.user.role).toBe(200);
      expect(res.json().items.map((p: { name: string }) => p.name)).toEqual([
        'List annual',
        'List weekly',
      ]);
      expect(res.json().total).toBe(2);
    }
    const all = await req('GET', '/api/v1/pm-templates?q=list&include_archived=true', technician);
    expect(all.json().total).toBe(3);
    // Wildcards in the search are literal.
    expect((await req('GET', '/api/v1/pm-templates?q=%25', admin)).json().total).toBe(0);
    expect((await req('GET', '/api/v1/pm-templates', requester)).statusCode).toBe(403);
    expect((await req('GET', '/api/v1/pm-templates', null)).statusCode).toBe(401);
  });

  test('GET one with its checklist in order; unknown 404; requesters 403', async () => {
    const template = await insertPmTemplate(t.db, {
      checklist: JSON.stringify([SEAL, GREASE]),
      estimated_minutes: 30,
    });
    const res = await req('GET', `/api/v1/pm-templates/${template.id}`, technician);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      id: template.id,
      name: template.name,
      description: '',
      checklist: [SEAL, GREASE],
      estimated_minutes: 30,
      version: 1,
      archived_at: null,
      created_at: template.created_at.toISOString(),
      updated_at: template.updated_at.toISOString(),
    });
    expect((await req('GET', `/api/v1/pm-templates/${newId()}`, admin)).statusCode).toBe(404);
    expect((await req('GET', `/api/v1/pm-templates/${template.id}`, requester)).statusCode).toBe(
      403,
    );
  });

  test('CSV and JSON export', async () => {
    await insertPmTemplate(t.db, {
      name: 'CSV pump check',
      description: 'Lock out, then check',
      checklist: JSON.stringify([SEAL]),
      estimated_minutes: 45,
    });
    const csv = await req('GET', '/api/v1/pm-templates?q=CSV%20pump&format=csv', technician);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const lines = csv.body.replace(/^﻿/, '').trim().split(/\r?\n/);
    expect(lines[0]).toBe('name,description,estimated_minutes,checklist,archived');
    expect(lines[1]).toBe(
      `CSV pump check,"Lock out, then check",45,"${JSON.stringify([SEAL]).replaceAll('"', '""')}",false`,
    );
    const json = await req('GET', '/api/v1/pm-templates?q=CSV%20pump&format=json', manager);
    expect(json.statusCode).toBe(200);
    expect(json.json()).toEqual({
      meta: expect.objectContaining({ title: 'PM templates', filters: expect.any(Object) }),
      items: [expect.objectContaining({ name: 'CSV pump check', checklist: [SEAL] })],
    });
  });
});

describe('POST /api/v1/pm-templates', () => {
  test('admins and managers create; audited; op_id retry returns the same template', async () => {
    for (const [who, name] of [
      [admin, 'Monthly pump check'],
      [manager, 'Quarterly fan check'],
    ] as const) {
      const body = {
        op_id: newId(),
        name: ` ${name} `,
        description: 'Lock out first.',
        checklist: [SEAL, { label: 'Grease the bearing' }],
        estimated_minutes: 60,
      };
      const res = await req('POST', '/api/v1/pm-templates', who, body);
      expect(res.statusCode).toBe(201);
      const template = res.json();
      expect(template).toMatchObject({
        name,
        description: 'Lock out first.',
        checklist: [SEAL, GREASE],
        estimated_minutes: 60,
        version: 1,
        archived_at: null,
        created_at: NOW.toISOString(),
      });
      expect(await auditFor(template.id)).toEqual([
        expect.objectContaining({
          action: 'pm_template.create',
          entity_type: 'pm_template',
          actor_id: who.user.id,
          site_id: null,
          details: {
            name,
            description: 'Lock out first.',
            checklist: [SEAL, GREASE],
            estimated_minutes: 60,
          },
        }),
      ]);
      const retry = await req('POST', '/api/v1/pm-templates', who, body);
      expect(retry.statusCode).toBe(201);
      expect(retry.json().id).toBe(template.id);
      expect(await auditFor(template.id)).toHaveLength(1);
    }
  });

  test('a duplicate name is 409 NAME_TAKEN, archived templates included', async () => {
    await insertPmTemplate(t.db, { name: 'Gone check', archived_at: NOW });
    const res = await req('POST', '/api/v1/pm-templates', admin, {
      op_id: newId(),
      name: 'Gone check',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({
      code: 'NAME_TAKEN',
      details: { name: 'Gone check' },
    });
  });

  test('validates the body, including the checklist', async () => {
    const res = await req('POST', '/api/v1/pm-templates', admin, {
      name: '',
      checklist: [{ label: '' }],
      estimated_minutes: -5,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
    expect(issuePaths(res.json())).toEqual([
      'checklist.0.label',
      'estimated_minutes',
      'name',
      'op_id',
    ]);
  });

  test('technicians and requesters cannot create; signed out is 401', async () => {
    const body = { op_id: newId(), name: 'Not allowed' };
    for (const who of [technician, requester]) {
      const res = await req('POST', '/api/v1/pm-templates', who, body);
      expect(res.statusCode).toBe(403);
      expect(res.json().error.details.action).toBe('pm_templates.manage');
    }
    expect((await req('POST', '/api/v1/pm-templates', null, body)).statusCode).toBe(401);
  });
});

describe('PATCH /api/v1/pm-templates/:id', () => {
  test('fields change with the current version; audited with the changes only', async () => {
    const template = await insertPmTemplate(t.db, {
      name: 'Edit me',
      checklist: JSON.stringify([SEAL]),
    });
    const res = await req('PATCH', `/api/v1/pm-templates/${template.id}`, manager, {
      version: 1,
      name: 'Edited',
      description: 'New description',
      checklist: [GREASE, { ...SEAL, is_required: false }],
      estimated_minutes: 20,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: 'Edited',
      description: 'New description',
      checklist: [GREASE, { ...SEAL, is_required: false }],
      estimated_minutes: 20,
      version: 2,
      updated_at: NOW.toISOString(),
    });
    expect(await auditFor(template.id)).toEqual([
      expect.objectContaining({
        action: 'pm_template.update',
        actor_id: manager.user.id,
        site_id: null,
        details: {
          changes: {
            name: { from: 'Edit me', to: 'Edited' },
            description: { from: '', to: 'New description' },
            checklist: { from: [SEAL], to: [GREASE, { ...SEAL, is_required: false }] },
            estimated_minutes: { from: null, to: 20 },
          },
        },
      }),
    ]);

    // Removing every step is allowed; generated work keeps its own copy (B-55).
    const cleared = await req('PATCH', `/api/v1/pm-templates/${template.id}`, admin, {
      version: 2,
      checklist: [],
      estimated_minutes: null,
    });
    expect(cleared.json()).toMatchObject({ checklist: [], estimated_minutes: null, version: 3 });
  });

  test('an edit that changes nothing writes nothing', async () => {
    const template = await insertPmTemplate(t.db, {
      name: 'Same',
      checklist: JSON.stringify([SEAL]),
      estimated_minutes: 10,
    });
    const res = await req('PATCH', `/api/v1/pm-templates/${template.id}`, admin, {
      version: 1,
      name: 'Same',
      description: '',
      checklist: [SEAL],
      estimated_minutes: 10,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().version).toBe(1);
    expect(await auditFor(template.id)).toEqual([]);
  });

  test('renaming to a taken name is 409 NAME_TAKEN', async () => {
    await insertPmTemplate(t.db, { name: 'Taken name' });
    const template = await insertPmTemplate(t.db);
    const res = await req('PATCH', `/api/v1/pm-templates/${template.id}`, admin, {
      version: 1,
      name: 'Taken name',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('NAME_TAKEN');
    expect(await auditFor(template.id)).toEqual([]);
  });

  test('stale version 409; unknown 404; validation 400; technician and requester 403', async () => {
    const template = await insertPmTemplate(t.db);
    await req('PATCH', `/api/v1/pm-templates/${template.id}`, admin, {
      version: 1,
      name: 'First edit',
    });
    const stale = await req('PATCH', `/api/v1/pm-templates/${template.id}`, manager, {
      version: 1,
      name: 'Second edit',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VERSION_CONFLICT');
    expect(stale.json().error.details.current).toMatchObject({ name: 'First edit', version: 2 });
    expect(
      (await req('PATCH', `/api/v1/pm-templates/${newId()}`, admin, { version: 1, name: 'X' }))
        .statusCode,
    ).toBe(404);
    const invalid = await req('PATCH', `/api/v1/pm-templates/${template.id}`, admin, {
      version: 2,
    });
    expect(invalid.statusCode).toBe(400);
    for (const who of [technician, requester]) {
      expect(
        (await req('PATCH', `/api/v1/pm-templates/${template.id}`, who, { version: 2, name: 'X' }))
          .statusCode,
      ).toBe(403);
    }
  });
});

describe('archive and restore /api/v1/pm-templates/:id', () => {
  test('idempotent and audited once per change', async () => {
    const template = await insertPmTemplate(t.db);
    expect(
      (await req('POST', `/api/v1/pm-templates/${template.id}/archive`, manager)).json(),
    ).toMatchObject({ archived_at: NOW.toISOString(), version: 2 });
    expect(
      (await req('POST', `/api/v1/pm-templates/${template.id}/archive`, manager)).json().version,
    ).toBe(2);
    expect(
      (await req('POST', `/api/v1/pm-templates/${template.id}/restore`, admin)).json(),
    ).toMatchObject({ archived_at: null, version: 3 });
    expect((await auditFor(template.id)).map((e) => e.action)).toEqual([
      'pm_template.archive',
      'pm_template.restore',
    ]);
    for (const who of [technician, requester]) {
      expect(
        (await req('POST', `/api/v1/pm-templates/${template.id}/archive`, who)).statusCode,
      ).toBe(403);
    }
    expect((await req('POST', `/api/v1/pm-templates/${newId()}/restore`, admin)).statusCode).toBe(
      404,
    );
  });

  test('a template used by an active schedule cannot be archived (B-56)', async () => {
    const template = await insertPmTemplate(t.db);
    const asset = await insertAsset(t.db, { site_id: siteId });
    const schedule = await insertPmSchedule(t.db, {
      site_id: siteId,
      asset_id: asset.id,
      template_id: template.id,
    });
    const res = await req('POST', `/api/v1/pm-templates/${template.id}/archive`, admin);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({
      code: 'TEMPLATE_IN_USE',
      details: { schedule_count: 1 },
    });
    expect(await auditFor(template.id)).toEqual([]);

    // Once its schedules are archived, the template can be archived too.
    await t.db
      .updateTable('pm_schedules')
      .set({ archived_at: NOW })
      .where('id', '=', schedule.id)
      .execute();
    const ok = await req('POST', `/api/v1/pm-templates/${template.id}/archive`, admin);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().archived_at).toBe(NOW.toISOString());
  });
});
