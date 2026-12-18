import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { pmGenerateJob } from '../../src/server/jobs/pm-generate.ts';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAsset,
  insertPmSchedule,
  insertPmTemplate,
  insertSite,
  insertUser,
  insertUserSite,
  insertWorkOrder,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

// 16 November 2026, 10:00 in Rome.
const NOW = new Date('2026-11-16T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let managerB: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let tech: { id: string; name: string };
let template: { id: string; name: string };

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { time_zone: 'Europe/Rome' });
  siteB = await insertSite(t.db, { time_zone: 'Europe/Rome' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  tech = await insertUser(t.db, { role: 'technician', name: 'Tess Tech' });
  await insertUserSite(t.db, { user_id: tech.id, site_id: siteA.id });
  template = await insertPmTemplate(t.db, { name: 'Monthly pump check', estimated_minutes: 45 });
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

async function assetIn(siteId: string, code?: string) {
  return insertAsset(t.db, { site_id: siteId, ...(code ? { code, name: `${code} name` } : {}) });
}

function body(assetId: string, overrides: Record<string, unknown> = {}) {
  return {
    op_id: newId(),
    asset_id: assetId,
    template_id: template.id,
    recurrence: 'fixed',
    interval_count: 1,
    interval_unit: 'months',
    anchor_on: '2026-12-01',
    ...overrides,
  };
}

describe('POST /api/v1/pm-schedules', () => {
  test('a manager of the site creates; site from the asset; next due = first due; audited', async () => {
    const asset = await assetIn(siteA.id, 'PS-CREATE');
    const payload = body(asset.id, { lead_days: 5, priority: 'high', assignee_id: tech.id });
    const res = await req('POST', '/api/v1/pm-schedules', manager, payload);
    expect(res.statusCode).toBe(201);
    const schedule = res.json();
    expect(schedule).toMatchObject({
      site_id: siteA.id,
      asset_id: asset.id,
      asset_code: 'PS-CREATE',
      asset_active: true,
      template_id: template.id,
      template_name: 'Monthly pump check',
      trigger_type: 'calendar',
      recurrence: 'fixed',
      interval_count: 1,
      interval_unit: 'months',
      anchor_on: '2026-12-01',
      next_due_on: '2026-12-01',
      lead_days: 5,
      priority: 'high',
      assignee_id: tech.id,
      assignee_name: 'Tess Tech',
      open_wo: null,
      version: 1,
      archived_at: null,
      created_at: NOW.toISOString(),
    });
    expect(await auditFor(schedule.id)).toEqual([
      expect.objectContaining({
        action: 'pm_schedule.create',
        entity_type: 'pm_schedule',
        actor_id: manager.user.id,
        site_id: siteA.id,
        details: expect.objectContaining({ asset_id: asset.id, anchor_on: '2026-12-01' }),
      }),
    ]);
    const retry = await req('POST', '/api/v1/pm-schedules', manager, payload);
    expect(retry.statusCode).toBe(201);
    expect(retry.json().id).toBe(schedule.id);
    expect(await auditFor(schedule.id)).toHaveLength(1);
  });

  test('validation: body, lead days, asset, template and assignee', async () => {
    const asset = await assetIn(siteA.id);
    const bad = await req('POST', '/api/v1/pm-schedules', manager, {
      asset_id: asset.id,
      interval_count: 0,
    });
    expect(bad.statusCode).toBe(400);
    expect(issuePaths(bad.json())).toEqual([
      'anchor_on',
      'interval_count',
      'interval_unit',
      'op_id',
      'recurrence',
      'template_id',
    ]);
    const lead = await req(
      'POST',
      '/api/v1/pm-schedules',
      manager,
      body(asset.id, { interval_unit: 'weeks', lead_days: 7 }),
    );
    expect(issuePaths(lead.json())).toEqual(['lead_days']);

    const archivedTemplate = await insertPmTemplate(t.db, { archived_at: NOW });
    const archivedAsset = await insertAsset(t.db, { site_id: siteA.id, archived_at: NOW });
    const otherTech = await insertUser(t.db, { role: 'technician' });
    const cases: [Record<string, unknown>, string][] = [
      [body(archivedAsset.id), 'asset_id'],
      [body(newId()), 'asset_id'],
      [body(asset.id, { template_id: archivedTemplate.id }), 'template_id'],
      [body(asset.id, { assignee_id: otherTech.id }), 'assignee_id'],
      [body(asset.id, { assignee_id: manager.user.id }), 'assignee_id'],
    ];
    for (const [payload, path] of cases) {
      const res = await req('POST', '/api/v1/pm-schedules', manager, payload);
      expect(res.statusCode, path).toBe(400);
      expect(issuePaths(res.json()), path).toEqual([path]);
    }
  });

  test('an asset of another site is refused like a missing one', async () => {
    const assetB = await assetIn(siteB.id);
    const res = await req('POST', '/api/v1/pm-schedules', manager, body(assetB.id));
    expect(res.statusCode).toBe(400);
    expect(issuePaths(res.json())).toEqual(['asset_id']);
    expect((await req('POST', '/api/v1/pm-schedules', managerB, body(assetB.id))).statusCode).toBe(
      201,
    );
  });

  test('technicians and requesters cannot create; signed out is 401', async () => {
    const asset = await assetIn(siteA.id);
    for (const who of [technician, requester]) {
      const res = await req('POST', '/api/v1/pm-schedules', who, body(asset.id));
      expect(res.statusCode).toBe(403);
      expect(res.json().error.details.action).toBe('pm.manage');
    }
    expect((await req('POST', '/api/v1/pm-schedules', null, body(asset.id))).statusCode).toBe(401);
  });
});

describe('GET /api/v1/pm-schedules', () => {
  test('staff of the site read, soonest first; other sites hidden; requesters 403', async () => {
    const site = await insertSite(t.db, { time_zone: 'UTC' });
    const own = await signedIn(t.db, 'technician', [site.id]);
    const a1 = await assetIn(site.id, 'LIST-ONE');
    const a2 = await assetIn(site.id, 'LIST-TWO');
    const late = await insertPmSchedule(t.db, {
      site_id: site.id,
      asset_id: a1.id,
      template_id: template.id,
      next_due_on: '2027-02-01',
    });
    const soon = await insertPmSchedule(t.db, {
      site_id: site.id,
      asset_id: a2.id,
      template_id: template.id,
      next_due_on: '2026-12-01',
    });
    await insertPmSchedule(t.db, {
      site_id: site.id,
      asset_id: a2.id,
      template_id: template.id,
      archived_at: NOW,
    });
    const wo = await insertWorkOrder(t.db, {
      site_id: site.id,
      asset_id: a1.id,
      kind: 'preventive',
      pm_schedule_id: late.id,
      pm_template_id: template.id,
      due_key: '2027-01-01',
      status: 'in_progress',
    });

    const res = await req('GET', `/api/v1/pm-schedules?site_id=${site.id}`, own);
    expect(res.statusCode).toBe(200);
    expect(res.json().items.map((s: { id: string }) => s.id)).toEqual([soon.id, late.id]);
    expect(res.json().items[1].open_wo).toEqual({ id: wo.id, number: wo.number });
    expect(
      (
        await req('GET', `/api/v1/pm-schedules?site_id=${site.id}&include_archived=true`, own)
      ).json().total,
    ).toBe(3);
    expect(
      (await req('GET', `/api/v1/pm-schedules?site_id=${site.id}&q=list-two`, own)).json().total,
    ).toBe(1);
    expect(
      (await req('GET', `/api/v1/pm-schedules?asset_id=${a1.id}`, own)).json().items,
    ).toHaveLength(1);
    expect(
      (
        await req('GET', `/api/v1/pm-schedules?template_id=${template.id}&site_id=${site.id}`, own)
      ).json().total,
    ).toBe(2);

    // A user of another site sees none of them; the record is not found.
    const list = await req('GET', `/api/v1/pm-schedules?site_id=${site.id}`, technician);
    expect(list.json()).toEqual({ items: [], total: 0 });
    expect((await req('GET', `/api/v1/pm-schedules/${soon.id}`, technician)).statusCode).toBe(404);
    expect((await req('GET', `/api/v1/pm-schedules/${soon.id}`, own)).json().id).toBe(soon.id);
    expect((await req('GET', `/api/v1/pm-schedules/${newId()}`, admin)).statusCode).toBe(404);
    expect((await req('GET', '/api/v1/pm-schedules', requester)).statusCode).toBe(403);
    expect((await req('GET', '/api/v1/pm-schedules', null)).statusCode).toBe(401);
  });

  test('CSV export', async () => {
    const site = await insertSite(t.db);
    const own = await signedIn(t.db, 'manager', [site.id]);
    const asset = await assetIn(site.id, 'CSV-PUMP');
    await insertPmSchedule(t.db, {
      site_id: site.id,
      asset_id: asset.id,
      template_id: template.id,
      lead_days: 3,
    });
    const res = await req('GET', `/api/v1/pm-schedules?site_id=${site.id}&format=csv`, own);
    expect(res.statusCode).toBe(200);
    const lines = res.body.replace(/^﻿/, '').trim().split(/\r?\n/);
    expect(lines[0]).toBe(
      'asset,asset_name,template,trigger,recurrence,interval_count,interval_unit,anchor_on,next_due_on,lead_days,sensor,meter_interval,next_due_value,priority,assignee,open_work_order,archived',
    );
    expect(lines[1]).toBe(
      'CSV-PUMP,CSV-PUMP name,Monthly pump check,calendar,fixed,1,months,2026-12-01,2026-12-01,3,,,,medium,,,false',
    );
  });
});

describe('PATCH /api/v1/pm-schedules/:id', () => {
  async function created(overrides: Record<string, unknown> = {}) {
    const asset = await assetIn(siteA.id);
    return (await req('POST', '/api/v1/pm-schedules', manager, body(asset.id, overrides))).json();
  }

  test('planning fields change with the version; next due date untouched; audited', async () => {
    const schedule = await created();
    const other = await insertPmTemplate(t.db, { name: 'Other check' });
    const res = await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, manager, {
      version: 1,
      template_id: other.id,
      priority: 'critical',
      assignee_id: tech.id,
      lead_days: 10,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      template_name: 'Other check',
      priority: 'critical',
      assignee_id: tech.id,
      lead_days: 10,
      next_due_on: '2026-12-01',
      version: 2,
    });
    const [, update] = await auditFor(schedule.id);
    expect(update).toMatchObject({
      action: 'pm_schedule.update',
      site_id: siteA.id,
      details: {
        changes: {
          template_id: { from: template.id, to: other.id },
          priority: { from: 'medium', to: 'critical' },
          assignee_id: { from: null, to: tech.id },
          lead_days: { from: 0, to: 10 },
        },
      },
    });
    // Nothing changed: nothing written.
    const same = await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, manager, {
      version: 2,
      priority: 'critical',
    });
    expect(same.json().version).toBe(2);
    expect(await auditFor(schedule.id)).toHaveLength(2);
  });

  test('a changed recurrence recomputes the next due date after the last generated one', async () => {
    const schedule = await created({ anchor_on: '2026-10-31' });
    // The job generated October and November meanwhile.
    for (const dueKey of ['2026-10-31', '2026-11-30']) {
      await insertWorkOrder(t.db, {
        site_id: siteA.id,
        asset_id: schedule.asset_id,
        kind: 'preventive',
        status: 'completed',
        pm_schedule_id: schedule.id,
        pm_template_id: template.id,
        due_key: dueKey,
      });
    }
    await t.db
      .updateTable('pm_schedules')
      .set({ next_due_on: '2026-12-31' })
      .where('id', '=', schedule.id)
      .execute();
    const res = await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, manager, {
      version: 1,
      interval_unit: 'weeks',
      interval_count: 2,
      anchor_on: '2026-11-02',
    });
    expect(res.json().next_due_on).toBe('2026-12-14');
    const [, update] = await auditFor(schedule.id);
    expect(update?.details).toMatchObject({
      changes: { next_due_on: { from: '2026-12-31', to: '2026-12-14' } },
    });

    // Without generated work: the new first due date.
    const fresh = await created();
    const moved = await req('PATCH', `/api/v1/pm-schedules/${fresh.id}`, manager, {
      version: 1,
      anchor_on: '2027-01-15',
    });
    expect(moved.json().next_due_on).toBe('2027-01-15');
  });

  test('the job value is kept: an edit after a generation does not reset next_due_on', async () => {
    const schedule = await created({ anchor_on: '2026-11-16' });
    await pmGenerateJob.run({
      db: t.db,
      now: NOW,
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    });
    const generated = await req('GET', `/api/v1/pm-schedules/${schedule.id}`, manager);
    // The job does not bump the version (B-58).
    expect(generated.json()).toMatchObject({ next_due_on: '2026-12-16', version: 1 });
    expect(generated.json().open_wo).not.toBeNull();
    const res = await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, manager, {
      version: 1,
      priority: 'low',
    });
    expect(res.json()).toMatchObject({ next_due_on: '2026-12-16', priority: 'low' });
  });

  test('lead days are checked against the merged rule', async () => {
    const schedule = await created({ lead_days: 20 });
    const res = await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, manager, {
      version: 1,
      interval_unit: 'weeks',
    });
    expect(res.statusCode).toBe(400);
    expect(issuePaths(res.json())).toEqual(['lead_days']);
  });

  test('stale version 409; other site 404; technician 403; invalid template 400', async () => {
    const schedule = await created();
    await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, manager, {
      version: 1,
      priority: 'low',
    });
    const stale = await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, admin, {
      version: 1,
      priority: 'high',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.details.current).toMatchObject({ priority: 'low', version: 2 });
    expect(
      (
        await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, managerB, {
          version: 2,
          priority: 'high',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, technician, {
          version: 2,
          priority: 'high',
        })
      ).statusCode,
    ).toBe(403);
    const archived = await insertPmTemplate(t.db, { archived_at: NOW });
    const res = await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, admin, {
      version: 2,
      template_id: archived.id,
    });
    expect(issuePaths(res.json())).toEqual(['template_id']);
    const assignee = await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, admin, {
      version: 2,
      assignee_id: managerB.user.id,
    });
    expect(issuePaths(assignee.json())).toEqual(['assignee_id']);
    const asset = await req('PATCH', `/api/v1/pm-schedules/${schedule.id}`, admin, {
      version: 2,
      asset_id: newId(),
    });
    expect(asset.statusCode).toBe(400);
  });
});

describe('archive and restore /api/v1/pm-schedules/:id', () => {
  test('idempotent and audited; restore refused while the template is archived', async () => {
    const asset = await assetIn(siteA.id);
    const own = await insertPmTemplate(t.db);
    const schedule = (
      await req('POST', '/api/v1/pm-schedules', manager, body(asset.id, { template_id: own.id }))
    ).json();
    const archived = await req('POST', `/api/v1/pm-schedules/${schedule.id}/archive`, manager);
    expect(archived.json()).toMatchObject({ archived_at: NOW.toISOString(), version: 2 });
    expect(
      (await req('POST', `/api/v1/pm-schedules/${schedule.id}/archive`, manager)).json().version,
    ).toBe(2);

    await t.db
      .updateTable('pm_templates')
      .set({ archived_at: NOW })
      .where('id', '=', own.id)
      .execute();
    const refused = await req('POST', `/api/v1/pm-schedules/${schedule.id}/restore`, manager);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({
      code: 'TEMPLATE_ARCHIVED',
      details: { template_id: own.id },
    });
    await t.db
      .updateTable('pm_templates')
      .set({ archived_at: null })
      .where('id', '=', own.id)
      .execute();
    expect(
      (await req('POST', `/api/v1/pm-schedules/${schedule.id}/restore`, manager)).json(),
    ).toMatchObject({ archived_at: null, version: 3 });
    expect((await auditFor(schedule.id)).map((e) => e.action)).toEqual([
      'pm_schedule.create',
      'pm_schedule.archive',
      'pm_schedule.restore',
    ]);
    expect(
      (await req('POST', `/api/v1/pm-schedules/${schedule.id}/archive`, technician)).statusCode,
    ).toBe(403);
    expect(
      (await req('POST', `/api/v1/pm-schedules/${schedule.id}/archive`, managerB)).statusCode,
    ).toBe(404);
  });
});

describe('GET /api/v1/pm-forecast', () => {
  test('occurrences of the next days from the site today, open work included', async () => {
    const site = await insertSite(t.db, { time_zone: 'Europe/Rome' });
    const own = await signedIn(t.db, 'technician', [site.id]);
    const asset = await assetIn(site.id, 'FC-PUMP');
    const fixed = await insertPmSchedule(t.db, {
      site_id: site.id,
      asset_id: asset.id,
      template_id: template.id,
      anchor_on: '2026-10-31',
      next_due_on: '2026-12-31',
    });
    const wo = await insertWorkOrder(t.db, {
      site_id: site.id,
      asset_id: asset.id,
      kind: 'preventive',
      pm_schedule_id: fixed.id,
      pm_template_id: template.id,
      due_key: '2026-11-30',
      due_on: '2026-11-30',
    });
    const floating = await insertPmSchedule(t.db, {
      site_id: site.id,
      asset_id: (await assetIn(site.id, 'FC-FAN')).id,
      template_id: template.id,
      recurrence: 'floating',
      interval_unit: 'days',
      interval_count: 40,
      anchor_on: '2026-11-10',
      next_due_on: '2026-11-10',
    });
    // Inactive assets are left out.
    await insertPmSchedule(t.db, {
      site_id: site.id,
      asset_id: (await insertAsset(t.db, { site_id: site.id, status: 'decommissioned' })).id,
      template_id: template.id,
    });

    const res = await req('GET', `/api/v1/pm-forecast?site_id=${site.id}`, own);
    expect(res.statusCode).toBe(200);
    expect(res.json().truncated).toBe(false);
    expect(
      res
        .json()
        .items.map((i: Record<string, unknown>) => [
          i.due_on,
          i.asset_code,
          i.overdue,
          i.estimated,
          i.wo,
        ]),
    ).toEqual([
      ['2026-11-10', 'FC-FAN', true, false, null],
      ['2026-11-30', 'FC-PUMP', false, false, { id: wo.id, number: wo.number }],
      ['2026-12-26', 'FC-FAN', false, true, null],
      ['2026-12-31', 'FC-PUMP', false, false, null],
      ['2027-01-31', 'FC-PUMP', false, false, null],
      ['2027-02-04', 'FC-FAN', false, true, null],
    ]);
    expect(res.json().items[0]).toMatchObject({
      schedule_id: floating.id,
      template_name: 'Monthly pump check',
      estimated_minutes: 45,
      priority: 'medium',
    });

    const short = await req('GET', `/api/v1/pm-forecast?asset_id=${asset.id}&days=31`, own);
    expect(short.json().items.map((i: { due_on: string }) => i.due_on)).toEqual(['2026-11-30']);
    // Other sites' schedules never appear.
    expect((await req('GET', `/api/v1/pm-forecast?site_id=${site.id}`, technician)).json()).toEqual(
      {
        items: [],
        truncated: false,
        meter: [],
      },
    );
    expect((await req('GET', '/api/v1/pm-forecast', requester)).statusCode).toBe(403);
    expect((await req('GET', '/api/v1/pm-forecast?days=0', own)).statusCode).toBe(400);
  });

  test('a user without sites gets an empty forecast and list', async () => {
    const lonely = await signedIn(t.db, 'manager', []);
    expect((await req('GET', '/api/v1/pm-forecast', lonely)).json()).toEqual({
      items: [],
      truncated: false,
      meter: [],
    });
    expect((await req('GET', '/api/v1/pm-schedules', lonely)).json()).toEqual({
      items: [],
      total: 0,
    });
  });

  test('more than the row limit is truncated', async () => {
    const site = await insertSite(t.db, { time_zone: 'UTC' });
    const own = await signedIn(t.db, 'manager', [site.id]);
    // 23 daily schedules × 90 days = 2,070 occurrences.
    for (let i = 0; i < 23; i += 1) {
      await insertPmSchedule(t.db, {
        site_id: site.id,
        asset_id: (await assetIn(site.id)).id,
        template_id: template.id,
        interval_unit: 'days',
        anchor_on: '2026-11-16',
        next_due_on: '2026-11-16',
      });
    }
    const res = await req('GET', `/api/v1/pm-forecast?site_id=${site.id}`, own);
    expect(res.json().truncated).toBe(true);
    expect(res.json().items).toHaveLength(2000);
  });
});
