// Meter-based PM and meter readings entered by hand (PRD PM-01, PM-02; DECISIONS B-99): meter
// schedules on counter sensors, their generation by the pm.generate job, the forecast's meter
// list, `POST /sensors/:id/readings`, and condition-based PM's due date.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { pmGenerateJob } from '../../src/server/jobs/pm-generate.ts';
import type { SchedulerLogger } from '../../src/server/jobs/scheduler.ts';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAsset,
  insertPmSchedule,
  insertPmTemplate,
  insertRule,
  insertSensor,
  insertSite,
  insertWoEvent,
} from '../factories.ts';
import { type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

let t: TestApp;
/** Moves on a minute per step, so readings and generations never share an instant. */
let clock = new Date('2026-12-18T09:00:00.000Z');
const tick = () => {
  clock = new Date(clock.getTime() + 60_000);
  return clock;
};
let site: { id: string };
let otherSite: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let template: { id: string; name: string };
let codeCount = 0;

const SILENT: SchedulerLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

beforeAll(async () => {
  t = await createTestApp({ now: () => clock });
  site = await insertSite(t.db, { code: 'MP', time_zone: 'Europe/Rome' });
  otherSite = await insertSite(t.db, { code: 'MX' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [site.id]);
  technician = await signedIn(t.db, 'technician', [site.id]);
  requester = await signedIn(t.db, 'requester', [site.id]);
  template = await insertPmTemplate(t.db, {
    name: 'Compressor 500 h service',
    checklist: JSON.stringify([{ label: 'Change the oil', is_required: true }]),
    estimated_minutes: 90,
  });
});
afterAll(() => t.close());

/** A compressor with an `hours` counter in `siteId`. */
async function compressor(siteId = site.id, kind: 'counter' | 'gauge' = 'counter') {
  codeCount += 1;
  const asset = await insertAsset(t.db, { site_id: siteId, code: `MP-COMP-${codeCount}` });
  const sensor = await insertSensor(t.db, {
    site_id: siteId,
    asset_id: asset.id,
    sensor_key: 'hours',
    unit: 'h',
    kind,
  });
  return { asset, sensor };
}

function req(method: 'GET' | 'POST' | 'PATCH', url: string, who: SignedIn, payload?: object) {
  return t.app.inject({ method, url: `/api/v1${url}`, headers: who.headers, payload });
}

function meterBody(assetId: string, sensorId: string, overrides: Record<string, unknown> = {}) {
  return {
    op_id: newId(),
    trigger_type: 'meter',
    asset_id: assetId,
    template_id: template.id,
    recurrence: 'fixed',
    sensor_id: sensorId,
    meter_interval: 500,
    next_due_value: 1500,
    priority: 'high',
    ...overrides,
  };
}

async function meterSchedule(overrides: Record<string, unknown> = {}) {
  const { asset, sensor } = await compressor();
  const res = await req(
    'POST',
    '/pm-schedules',
    manager,
    meterBody(asset.id, sensor.id, overrides),
  );
  expect(res.statusCode).toBe(201);
  return { asset, sensor, schedule: res.json() as { id: string; version: number } };
}

/** A meter reading entered by `who` at the next minute. */
function read(sensorId: string, value: number, who: SignedIn = technician) {
  return req('POST', `/sensors/${sensorId}/readings`, who, {
    value,
    at: tick().toISOString(),
  });
}

async function generate() {
  await pmGenerateJob.run({ db: t.db, now: tick(), log: SILENT });
}

async function workOrdersOf(scheduleId: string) {
  return t.db
    .selectFrom('work_orders')
    .selectAll()
    .where('pm_schedule_id', '=', scheduleId)
    .orderBy('created_at')
    .execute();
}

async function nextDueValue(scheduleId: string) {
  const row = await t.db
    .selectFrom('pm_schedules')
    .select('next_due_value')
    .where('id', '=', scheduleId)
    .executeTakeFirstOrThrow();
  return row.next_due_value;
}

describe('meter schedules: API', () => {
  test('a manager creates one on a counter of the asset; a retry returns it', async () => {
    const { asset, sensor } = await compressor();
    const body = meterBody(asset.id, sensor.id);
    const res = await req('POST', '/pm-schedules', manager, body);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      trigger_type: 'meter',
      recurrence: 'fixed',
      interval_count: null,
      interval_unit: null,
      anchor_on: null,
      next_due_on: null,
      lead_days: 0,
      priority: 'high',
      meter: {
        sensor_id: sensor.id,
        sensor_key: 'hours',
        unit: 'h',
        interval: 500,
        next_due_value: 1500,
        value: null,
        value_at: null,
      },
    });
    const again = await req('POST', '/pm-schedules', manager, body);
    expect(again.statusCode).toBe(201);
    expect(again.json().id).toBe(res.json().id);
    const audits = await t.db
      .selectFrom('audit_events')
      .select(['action', 'details'])
      .where('entity_id', '=', res.json().id)
      .execute();
    expect(audits).toEqual([
      {
        action: 'pm_schedule.create',
        details: expect.objectContaining({
          trigger_type: 'meter',
          sensor_id: sensor.id,
          meter_interval: 500,
          next_due_value: 1500,
          lead_days: 0,
        }),
      },
    ]);
  });

  test('the sensor must be an active counter of the asset', async () => {
    const gauge = await compressor(site.id, 'gauge');
    const other = await compressor();
    const { asset, sensor } = await compressor();
    await t.db
      .updateTable('sensors')
      .set({ archived_at: clock })
      .where('id', '=', sensor.id)
      .execute();
    for (const [assetId, sensorId] of [
      [gauge.asset.id, gauge.sensor.id],
      [asset.id, other.sensor.id],
      [asset.id, sensor.id],
    ] as const) {
      const res = await req('POST', '/pm-schedules', manager, meterBody(assetId, sensorId));
      expect(res.statusCode).toBe(400);
      expect(res.json().error.details.issues[0].path).toBe('sensor_id');
    }
  });

  test('meter schedules take no calendar fields; the interval must be positive', async () => {
    const { asset, sensor } = await compressor();
    for (const extra of [{ lead_days: 3 }, { interval_count: 1 }, { meter_interval: 0 }]) {
      const res = await req(
        'POST',
        '/pm-schedules',
        manager,
        meterBody(asset.id, sensor.id, extra),
      );
      expect(res.statusCode).toBe(400);
    }
  });

  test('technicians and requesters cannot create one; another site is refused', async () => {
    const { asset, sensor } = await compressor();
    expect(
      (await req('POST', '/pm-schedules', technician, meterBody(asset.id, sensor.id))).statusCode,
    ).toBe(403);
    expect(
      (await req('POST', '/pm-schedules', requester, meterBody(asset.id, sensor.id))).statusCode,
    ).toBe(403);
    const foreign = await compressor(otherSite.id);
    const res = await req(
      'POST',
      '/pm-schedules',
      manager,
      meterBody(foreign.asset.id, foreign.sensor.id),
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.issues[0].path).toBe('asset_id');
  });

  test('editing: interval and due reading, not calendar fields', async () => {
    const { schedule } = await meterSchedule();
    const res = await req('PATCH', `/pm-schedules/${schedule.id}`, manager, {
      version: schedule.version,
      next_due_value: 400,
      meter_interval: 250,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().meter).toMatchObject({ interval: 250, next_due_value: 400 });
    const refused = await req('PATCH', `/pm-schedules/${schedule.id}`, manager, {
      version: res.json().version,
      anchor_on: '2027-01-01',
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.details.issues[0].path).toBe('anchor_on');
  });

  test('calendar schedules refuse meter fields', async () => {
    const { asset } = await compressor();
    const calendar = await insertPmSchedule(t.db, {
      site_id: site.id,
      asset_id: asset.id,
      template_id: template.id,
    });
    const res = await req('PATCH', `/pm-schedules/${calendar.id}`, manager, {
      version: 1,
      next_due_value: 10,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.issues[0].path).toBe('next_due_value');
  });

  test('a counter used by a meter schedule cannot become a gauge', async () => {
    const { sensor } = await meterSchedule();
    const res = await req('PATCH', `/sensors/${sensor.id}`, manager, {
      version: 1,
      kind: 'gauge',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('SENSOR_IN_USE');
  });
});

describe('meter schedules: generation', () => {
  test('fixed: one work order once the meter reaches the due reading, due today', async () => {
    const { asset, sensor, schedule } = await meterSchedule();
    expect((await read(sensor.id, 1490)).statusCode).toBe(200);
    await generate();
    expect(await workOrdersOf(schedule.id)).toEqual([]);

    expect((await read(sensor.id, 1502)).statusCode).toBe(200);
    await generate();
    const [wo] = await workOrdersOf(schedule.id);
    expect(wo).toMatchObject({
      kind: 'preventive',
      title: 'Compressor 500 h service',
      asset_id: asset.id,
      priority: 'high',
      due_on: '2026-12-18',
      planned_start_on: '2026-12-18',
      pm_template_id: template.id,
      due_key: expect.stringMatching(/^m:1500@2026-12-18T/),
      estimated_minutes: 90,
      created_by: null,
    });
    expect(await nextDueValue(schedule.id)).toBe(2000);
    const checklist = await t.db
      .selectFrom('wo_checklist_items')
      .select('label')
      .where('wo_id', '=', wo?.id as string)
      .execute();
    expect(checklist).toEqual([{ label: 'Change the oil' }]);
    const audit = await t.db
      .selectFrom('audit_events')
      .select(['action', 'actor_type', 'details'])
      .where('entity_id', '=', wo?.id as string)
      .executeTakeFirstOrThrow();
    expect(audit).toMatchObject({
      action: 'work_order.create',
      actor_type: 'system',
      details: expect.objectContaining({
        due_key: expect.stringMatching(/^m:1500@2026-12-18T/),
        due_value: 1500,
        meter_value: 1502,
        skipped: [],
        skipped_count: 0,
      }),
    });

    // More readings and runs while the work is open add nothing.
    await read(sensor.id, 2100);
    await generate();
    await generate();
    expect(await workOrdersOf(schedule.id)).toHaveLength(1);

    // Once it is done, the passed due reading generates the next work.
    await t.db
      .updateTable('work_orders')
      .set({ status: 'completed' })
      .where('id', '=', wo?.id as string)
      .execute();
    await generate();
    const wos = await workOrdersOf(schedule.id);
    expect(wos).toHaveLength(2);
    expect(wos[1]?.due_key).toEqual(expect.stringMatching(/^m:2000@2026-12-18T/));
    expect(await nextDueValue(schedule.id)).toBe(2500);
  });

  test('fixed: a meter past several due readings generates the latest, the others skipped', async () => {
    const { sensor, schedule } = await meterSchedule();
    await read(sensor.id, 2730);
    await generate();
    const [wo] = await workOrdersOf(schedule.id);
    expect(wo?.due_key).toEqual(expect.stringMatching(/^m:2500@2026-12-18T/));
    const audit = await t.db
      .selectFrom('audit_events')
      .select('details')
      .where('entity_id', '=', wo?.id as string)
      .executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({ skipped: [1500, 2000], skipped_count: 2 });
    expect(await nextDueValue(schedule.id)).toBe(3000);
  });

  test('floating: the next work is due one interval after the meter at the close', async () => {
    const { sensor, schedule } = await meterSchedule({ recurrence: 'floating' });
    await read(sensor.id, 1520);
    await generate();
    const [wo] = await workOrdersOf(schedule.id);
    expect(wo?.due_key).toEqual(expect.stringMatching(/^m:1500@2026-12-18T/));
    expect(await nextDueValue(schedule.id)).toBe(1500);

    await read(sensor.id, 1610);
    const closed = tick();
    await t.db
      .updateTable('work_orders')
      .set({ status: 'completed', updated_at: closed })
      .where('id', '=', wo?.id as string)
      .execute();
    await insertWoEvent(t.db, {
      wo_id: wo?.id as string,
      user_id: technician.user.id,
      event_type: 'status_change',
      from_status: 'in_progress',
      to_status: 'completed',
      occurred_at: closed,
    });
    await read(sensor.id, 1700);
    await generate();
    // Closed at 1,610 h: due at 2,110 h.
    expect(await nextDueValue(schedule.id)).toBe(2110);
    expect(await workOrdersOf(schedule.id)).toHaveLength(1);
    await read(sensor.id, 2110);
    await generate();
    const wos = await workOrdersOf(schedule.id);
    expect(wos).toHaveLength(2);
    expect(wos[1]?.due_key).toEqual(expect.stringMatching(/^m:2110@2026-12-18T/));
  });

  test('no work without readings, for an archived sensor or an inactive asset', async () => {
    const quiet = await meterSchedule({ next_due_value: 0 });
    const archived = await meterSchedule({ next_due_value: 0 });
    await read(archived.sensor.id, 10);
    await t.db
      .updateTable('sensors')
      .set({ archived_at: clock })
      .where('id', '=', archived.sensor.id)
      .execute();
    const retired = await meterSchedule({ next_due_value: 0 });
    await read(retired.sensor.id, 10);
    await t.db
      .updateTable('assets')
      .set({ status: 'decommissioned' })
      .where('id', '=', retired.asset.id)
      .execute();
    await generate();
    for (const { schedule } of [quiet, archived, retired]) {
      expect(await workOrdersOf(schedule.id)).toEqual([]);
    }
  });

  test('a replaced meter: the manager sets the next due reading and the schedule resumes', async () => {
    const { sensor, schedule } = await meterSchedule({ next_due_value: 100, meter_interval: 100 });
    await read(sensor.id, 120);
    await generate();
    const [first] = await workOrdersOf(schedule.id);
    await t.db
      .updateTable('work_orders')
      .set({ status: 'completed' })
      .where('id', '=', first?.id as string)
      .execute();
    // The new meter starts again from zero; the reading is entered by the device, not by hand.
    await t.db.updateTable('sensors').set({ last_value: 5 }).where('id', '=', sensor.id).execute();
    await generate();
    expect(await workOrdersOf(schedule.id)).toHaveLength(1);
    const current = await req('GET', `/pm-schedules/${schedule.id}`, manager);
    await req('PATCH', `/pm-schedules/${schedule.id}`, manager, {
      version: current.json().version,
      next_due_value: 100,
    });
    await t.db
      .updateTable('sensors')
      .set({ last_value: 104 })
      .where('id', '=', sensor.id)
      .execute();
    await generate();
    expect(await workOrdersOf(schedule.id)).toHaveLength(2);
  });

  test('the forecast lists meter schedules without open work, nearest to due first', async () => {
    const near = await meterSchedule({ next_due_value: 1000 });
    const far = await meterSchedule({ next_due_value: 5000 });
    await read(near.sensor.id, 900);
    await read(far.sensor.id, 900);
    const res = await req('GET', `/pm-forecast?site_id=${site.id}`, manager);
    expect(res.statusCode).toBe(200);
    const mine = res
      .json()
      .meter.filter((m: { schedule_id: string }) =>
        [near.schedule.id, far.schedule.id].includes(m.schedule_id),
      );
    expect(mine).toEqual([
      expect.objectContaining({
        schedule_id: near.schedule.id,
        sensor_key: 'hours',
        unit: 'h',
        due_value: 1000,
        value: 900,
      }),
      expect.objectContaining({ schedule_id: far.schedule.id, due_value: 5000 }),
    ]);
  });
});

describe('meter readings by hand', () => {
  test('a technician enters one; it becomes the latest value, audited once', async () => {
    const { sensor } = await compressor();
    const at = tick().toISOString();
    const res = await req('POST', `/sensors/${sensor.id}/readings`, technician, {
      value: 812.5,
      at,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: sensor.id, last_value: 812.5, last_at: at });
    // A retry with the same instant changes nothing.
    const again = await req('POST', `/sensors/${sensor.id}/readings`, technician, {
      value: 812.5,
      at,
    });
    expect(again.statusCode).toBe(200);
    const audits = await t.db
      .selectFrom('audit_events')
      .select(['action', 'actor_id', 'details'])
      .where('entity_id', '=', sensor.id)
      .where('action', '=', 'sensor.reading')
      .execute();
    expect(audits).toEqual([
      {
        action: 'sensor.reading',
        actor_id: technician.user.id,
        details: { sensor_key: 'hours', value: 812.5, at },
      },
    ]);
  });

  test('drives the sensor rules like device readings', async () => {
    const { sensor } = await compressor();
    const rule = await insertRule(t.db, {
      site_id: site.id,
      sensor_id: sensor.id,
      name: 'Service hours reached',
      operator: '>=',
      threshold: 1000,
    });
    expect((await read(sensor.id, 1001)).statusCode).toBe(200);
    const alerts = await t.db
      .selectFrom('alerts')
      .select('value')
      .where('rule_id', '=', rule.id)
      .execute();
    expect(alerts).toEqual([{ value: 1001 }]);
  });

  test('refused: lower than the latest, a gauge, an archived sensor, a future time', async () => {
    const { sensor } = await compressor();
    await read(sensor.id, 500);
    const lower = await read(sensor.id, 499);
    expect(lower.statusCode).toBe(409);
    expect(lower.json().error).toMatchObject({ code: 'METER_DECREASED', details: { latest: 500 } });

    const gauge = await compressor(site.id, 'gauge');
    expect((await read(gauge.sensor.id, 1)).json().error.code).toBe('SENSOR_NOT_COUNTER');

    const future = await req('POST', `/sensors/${sensor.id}/readings`, technician, {
      value: 600,
      at: new Date(clock.getTime() + 10 * 60_000).toISOString(),
    });
    expect(future.statusCode).toBe(400);
    expect(future.json().error.details.issues[0].path).toBe('at');

    await t.db
      .updateTable('sensors')
      .set({ archived_at: clock })
      .where('id', '=', sensor.id)
      .execute();
    expect((await read(sensor.id, 600)).json().error.code).toBe('SENSOR_ARCHIVED');
  });

  test('requesters cannot; another site or an unknown sensor is not found', async () => {
    const { sensor } = await compressor();
    expect((await read(sensor.id, 1, requester)).statusCode).toBe(403);
    const foreign = await compressor(otherSite.id);
    expect((await read(foreign.sensor.id, 1, manager)).statusCode).toBe(404);
    expect((await read(newId(), 1)).statusCode).toBe(404);
    // Admins may enter readings in any site.
    expect((await read(foreign.sensor.id, 1, admin)).statusCode).toBe(200);
  });
});

describe('condition-based PM', () => {
  test('a rule with a template makes preventive work due and planned today', async () => {
    const { asset, sensor } = await compressor();
    await insertRule(t.db, {
      site_id: site.id,
      sensor_id: sensor.id,
      name: 'Oil hours',
      operator: '>=',
      threshold: 100,
      action: 'alert_wo',
      wo_priority: 'medium',
      pm_template_id: template.id,
    });
    await read(sensor.id, 120);
    const wo = await t.db
      .selectFrom('work_orders')
      .selectAll()
      .where('asset_id', '=', asset.id)
      .executeTakeFirstOrThrow();
    expect(wo).toMatchObject({
      kind: 'preventive',
      title: template.name,
      due_on: '2026-12-18',
      planned_start_on: '2026-12-18',
      pm_schedule_id: null,
    });
  });
});
