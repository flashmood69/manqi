import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { pmGenerateJob } from '../../src/server/jobs/pm-generate.ts';
import { createScheduler, type SchedulerLogger } from '../../src/server/jobs/scheduler.ts';
import { addDays, siteToday } from '../../src/shared/domain/pm.ts';
import {
  insertAsset,
  insertPmSchedule,
  insertPmTemplate,
  insertSite,
  insertUser,
  insertUserSite,
  insertWoEvent,
} from '../factories.ts';
import { createMigratedDatabase, type FreshDatabase } from '../helpers/testDatabase.ts';

let fresh: FreshDatabase;
beforeAll(async () => {
  fresh = await createMigratedDatabase();
});
afterAll(() => fresh.drop());
// Each test sees only its own schedules.
beforeEach(async () => {
  await fresh.db
    .updateTable('pm_schedules')
    .set({ archived_at: new Date('2026-01-01T00:00:00Z') })
    .where('archived_at', 'is', null)
    .execute();
  await fresh.db.deleteFrom('job_state').execute();
});

type LoggedLine = { level: string; obj: Record<string, unknown>; msg: string };

function captureLog(): { lines: LoggedLine[]; log: SchedulerLogger } {
  const lines: LoggedLine[] = [];
  const at =
    (level: string) =>
    (obj: object, msg: string): void => {
      lines.push({ level, obj: obj as Record<string, unknown>, msg });
    };
  return {
    lines,
    log: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') },
  };
}

function run(now: Date | string) {
  const { log } = captureLog();
  return pmGenerateJob.run({
    db: fresh.db,
    now: typeof now === 'string' ? new Date(now) : now,
    log,
  });
}

const STEPS = [
  { label: 'Check the seal', is_required: true },
  { label: 'Grease the bearing', is_required: false },
  { label: 'Record the pressure', is_required: true },
];

/** A Rome site with an asset, a template and a monthly fixed schedule due 2026-12-01. */
async function setup(
  schedule: Partial<Parameters<typeof insertPmSchedule>[1]> = {},
  options: { timeZone?: string } = {},
) {
  const site = await insertSite(fresh.db, { time_zone: options.timeZone ?? 'Europe/Rome' });
  const asset = await insertAsset(fresh.db, { site_id: site.id });
  const template = await insertPmTemplate(fresh.db, {
    description: 'Lock out first.',
    checklist: JSON.stringify(STEPS),
    estimated_minutes: 45,
  });
  const pm = await insertPmSchedule(fresh.db, {
    site_id: site.id,
    asset_id: asset.id,
    template_id: template.id,
    anchor_on: '2026-12-01',
    next_due_on: '2026-12-01',
    ...schedule,
  });
  return { site, asset, template, schedule: pm };
}

function workOrdersOf(scheduleId: string) {
  return fresh.db
    .selectFrom('work_orders')
    .selectAll()
    .where('pm_schedule_id', '=', scheduleId)
    .orderBy('due_key')
    .execute();
}

function scheduleRow(id: string) {
  return fresh.db
    .selectFrom('pm_schedules')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

async function close(woId: string, to: 'completed' | 'cancelled', at: string) {
  const user = await insertUser(fresh.db, { role: 'manager' });
  await fresh.db.updateTable('work_orders').set({ status: to }).where('id', '=', woId).execute();
  await insertWoEvent(fresh.db, {
    wo_id: woId,
    user_id: user.id,
    event_type: 'status_change',
    from_status: 'in_progress',
    to_status: to,
    body: to === 'cancelled' ? 'Not needed' : null,
    occurred_at: new Date(at),
  });
}

describe('pm.generate', () => {
  test('is a one-minute job', () => {
    expect(pmGenerateJob.name).toBe('pm.generate');
    expect(pmGenerateJob.intervalMs).toBe(60_000);
  });

  test('generates the WO with the template content and the schedule planning, audited', async () => {
    const tech = await insertUser(fresh.db, { role: 'technician' });
    const { site, asset, template, schedule } = await setup();
    await insertUserSite(fresh.db, { user_id: tech.id, site_id: site.id });
    await fresh.db
      .updateTable('pm_schedules')
      .set({ priority: 'high', assignee_id: tech.id })
      .where('id', '=', schedule.id)
      .execute();

    // 2026-12-01 00:00 in Rome.
    const now = new Date('2026-11-30T23:00:00Z');
    await run(now);
    const [wo, ...others] = await workOrdersOf(schedule.id);
    expect(others).toEqual([]);
    expect(wo).toMatchObject({
      site_id: site.id,
      asset_id: asset.id,
      kind: 'preventive',
      status: 'open',
      title: template.name,
      description: 'Lock out first.',
      estimated_minutes: 45,
      priority: 'high',
      assignee_id: tech.id,
      category_id: null,
      created_by: null,
      due_on: '2026-12-01',
      planned_start_on: '2026-12-01',
      pm_schedule_id: schedule.id,
      pm_template_id: template.id,
      due_key: '2026-12-01',
      created_at: now,
    });

    const items = await fresh.db
      .selectFrom('wo_checklist_items')
      .select(['sort_order', 'label', 'is_required'])
      .where('wo_id', '=', wo?.id as string)
      .orderBy('sort_order')
      .execute();
    expect(items).toEqual(STEPS.map((s, i) => ({ sort_order: i + 1, ...s })));

    expect((await scheduleRow(schedule.id)).next_due_on).toBe('2027-01-01');
    // System bookkeeping does not bump the schedule's version (B-58).
    expect((await scheduleRow(schedule.id)).version).toBe(1);

    const events = await fresh.db
      .selectFrom('audit_events')
      .selectAll()
      .where('entity_id', '=', wo?.id as string)
      .execute();
    expect(events).toEqual([
      expect.objectContaining({
        action: 'work_order.create',
        actor_type: 'system',
        actor_id: null,
        entity_type: 'work_order',
        site_id: site.id,
        occurred_at: now,
        details: expect.objectContaining({
          number: wo?.number,
          kind: 'preventive',
          pm_schedule_id: schedule.id,
          pm_template_id: template.id,
          due_key: '2026-12-01',
          skipped: [],
          checklist_steps: 3,
          assignee_dropped: false,
        }),
      }),
    ]);
  });

  test('running twice for the same instant, or concurrently, gives one WO', async () => {
    const { schedule } = await setup();
    const now = '2026-12-01T08:00:00Z';
    await run(now);
    await run(now);
    expect(await workOrdersOf(schedule.id)).toHaveLength(1);

    const second = await setup();
    await Promise.all([run(now), run(now), run(now)]);
    expect(await workOrdersOf(second.schedule.id)).toHaveLength(1);
    const items = await fresh.db
      .selectFrom('wo_checklist_items as i')
      .innerJoin('work_orders as w', 'w.id', 'i.wo_id')
      .select('i.id')
      .where('w.pm_schedule_id', '=', second.schedule.id)
      .execute();
    expect(items).toHaveLength(3);
  });

  test('nothing before due − lead days at the site; from local midnight on', async () => {
    const { schedule } = await setup({ lead_days: 3 });
    // 2026-11-27 23:59 in Rome: not yet.
    await run('2026-11-27T22:59:00Z');
    expect(await workOrdersOf(schedule.id)).toEqual([]);
    // 2026-11-28 00:00 in Rome: generated, due on the occurrence.
    await run('2026-11-27T23:00:00Z');
    expect(await workOrdersOf(schedule.id)).toEqual([
      expect.objectContaining({ due_on: '2026-12-01', planned_start_on: '2026-12-01' }),
    ]);
  });

  test('the site time zone decides the day', async () => {
    const ny = await setup({}, { timeZone: 'America/New_York' });
    // 2026-12-01 03:00Z: already 1 December in Rome, still 30 November in New York.
    await run('2026-12-01T03:00:00Z');
    expect(await workOrdersOf(ny.schedule.id)).toEqual([]);
    await run('2026-12-01T05:00:00Z');
    expect(await workOrdersOf(ny.schedule.id)).toHaveLength(1);
  });

  test('one open WO per schedule; completed work no longer blocks', async () => {
    const { schedule } = await setup({ interval_unit: 'days', interval_count: 7 });
    await run('2026-12-01T08:00:00Z');
    const [first] = await workOrdersOf(schedule.id);
    // Next occurrence 2026-12-08: blocked while the first WO is open, in progress or on hold.
    for (const status of ['open', 'in_progress'] as const) {
      await fresh.db
        .updateTable('work_orders')
        .set({ status })
        .where('id', '=', first?.id as string)
        .execute();
      await run('2026-12-08T08:00:00Z');
      expect(await workOrdersOf(schedule.id), status).toHaveLength(1);
    }
    await fresh.db
      .updateTable('work_orders')
      .set({ status: 'on_hold', hold_reason: 'parts' })
      .where('id', '=', first?.id as string)
      .execute();
    await run('2026-12-08T08:00:00Z');
    expect(await workOrdersOf(schedule.id)).toHaveLength(1);

    await fresh.db
      .updateTable('work_orders')
      .set({ status: 'completed', hold_reason: null })
      .where('id', '=', first?.id as string)
      .execute();
    await run('2026-12-08T08:00:00Z');
    expect((await workOrdersOf(schedule.id)).map((w) => w.due_key)).toEqual([
      '2026-12-01',
      '2026-12-08',
    ]);
  });

  test('after downtime only the latest occurrence is generated; skipped ones are audited', async () => {
    const { schedule } = await setup({ anchor_on: '2026-01-31', next_due_on: '2026-01-31' });
    await run('2026-05-15T08:00:00Z');
    const wos = await workOrdersOf(schedule.id);
    expect(wos.map((w) => w.due_key)).toEqual(['2026-04-30']);
    const [event] = await fresh.db
      .selectFrom('audit_events')
      .select('details')
      .where('entity_id', '=', wos[0]?.id as string)
      .execute();
    expect(event?.details).toMatchObject({ skipped: ['2026-01-31', '2026-02-28', '2026-03-31'] });
    expect((await scheduleRow(schedule.id)).next_due_on).toBe('2026-05-31');
  });

  test('floating: due interval after the day the WO was completed or cancelled at the site', async () => {
    const { schedule } = await setup({
      recurrence: 'floating',
      interval_unit: 'days',
      interval_count: 30,
      lead_days: 2,
    });
    await run('2026-12-01T08:00:00Z');
    const [first] = await workOrdersOf(schedule.id);
    expect(first?.due_key).toBe('2026-12-01');
    // Until it is closed, next_due_on stays at the occurrence generated.
    expect((await scheduleRow(schedule.id)).next_due_on).toBe('2026-12-01');

    // Completed at 23:30 UTC on 2026-12-09: already 10 December in Rome.
    await close(first?.id as string, 'completed', '2026-12-09T23:30:00Z');
    await run('2026-12-10T08:00:00Z');
    // Not due yet; the job moves next_due_on to the computed date (no audit, no version).
    expect(await workOrdersOf(schedule.id)).toHaveLength(1);
    const moved = await scheduleRow(schedule.id);
    expect(moved).toMatchObject({ next_due_on: '2027-01-09', version: 1 });
    expect(
      await fresh.db
        .selectFrom('audit_events')
        .select('id')
        .where('entity_id', '=', schedule.id)
        .execute(),
    ).toEqual([]);

    // Generated from 2027-01-07 (lead 2 days), due 2027-01-09.
    await run('2027-01-06T08:00:00Z');
    expect(await workOrdersOf(schedule.id)).toHaveLength(1);
    await run('2027-01-07T08:00:00Z');
    const wos = await workOrdersOf(schedule.id);
    expect(wos.map((w) => w.due_key)).toEqual(['2026-12-01', '2027-01-09']);

    // A cancelled WO counts from the cancellation day.
    await close(wos[1]?.id as string, 'cancelled', '2027-01-20T10:00:00Z');
    await run('2027-02-17T08:00:00Z');
    expect((await workOrdersOf(schedule.id)).map((w) => w.due_key)).toEqual([
      '2026-12-01',
      '2027-01-09',
      '2027-02-19',
    ]);
  });

  test('floating: a closed WO without a status event counts from its last update', async () => {
    const { schedule } = await setup({
      recurrence: 'floating',
      interval_unit: 'days',
      interval_count: 10,
    });
    await run('2026-12-01T08:00:00Z');
    const [first] = await workOrdersOf(schedule.id);
    await fresh.db
      .updateTable('work_orders')
      .set({ status: 'completed', updated_at: new Date('2026-12-03T09:00:00Z') })
      .where('id', '=', first?.id as string)
      .execute();
    await run('2026-12-04T08:00:00Z');
    expect((await scheduleRow(schedule.id)).next_due_on).toBe('2026-12-13');
  });

  test('a schedule assignee who may no longer be assigned is dropped and noted', async () => {
    const { site, schedule } = await setup();
    const gone = await insertUser(fresh.db, { role: 'technician', disabled_at: new Date() });
    await insertUserSite(fresh.db, { user_id: gone.id, site_id: site.id });
    await fresh.db
      .updateTable('pm_schedules')
      .set({ assignee_id: gone.id })
      .where('id', '=', schedule.id)
      .execute();
    await run('2026-12-01T08:00:00Z');
    const [wo] = await workOrdersOf(schedule.id);
    expect(wo?.assignee_id).toBeNull();
    const [event] = await fresh.db
      .selectFrom('audit_events')
      .select('details')
      .where('entity_id', '=', wo?.id as string)
      .execute();
    expect(event?.details).toMatchObject({ assignee_id: null, assignee_dropped: true });
  });

  test('inactive assets, archived schedules and archived sites generate nothing', async () => {
    const decommissioned = await setup();
    await fresh.db
      .updateTable('assets')
      .set({ status: 'decommissioned' })
      .where('id', '=', decommissioned.asset.id)
      .execute();
    const archivedAsset = await setup();
    await fresh.db
      .updateTable('assets')
      .set({ archived_at: new Date() })
      .where('id', '=', archivedAsset.asset.id)
      .execute();
    const archivedSchedule = await setup();
    await fresh.db
      .updateTable('pm_schedules')
      .set({ archived_at: new Date() })
      .where('id', '=', archivedSchedule.schedule.id)
      .execute();
    const archivedSite = await setup();
    await fresh.db
      .updateTable('sites')
      .set({ archived_at: new Date() })
      .where('id', '=', archivedSite.site.id)
      .execute();

    await run('2026-12-01T08:00:00Z');
    for (const s of [decommissioned, archivedAsset, archivedSchedule, archivedSite]) {
      expect(await workOrdersOf(s.schedule.id)).toEqual([]);
      expect((await scheduleRow(s.schedule.id)).next_due_on).toBe('2026-12-01');
    }

    // Back in service: generation resumes.
    await fresh.db
      .updateTable('assets')
      .set({ status: 'operational' })
      .where('id', '=', decommissioned.asset.id)
      .execute();
    await run('2026-12-01T08:00:00Z');
    expect(await workOrdersOf(decommissioned.schedule.id)).toHaveLength(1);
  });

  test('a failing schedule is logged by id and does not stop the others; the run fails', async () => {
    const broken = await setup();
    // A blank step cannot become a WO checklist item (label check).
    await fresh.db
      .updateTable('pm_templates')
      .set({ checklist: JSON.stringify([{ label: '', is_required: false }]) })
      .where('id', '=', broken.template.id)
      .execute();
    const healthy = await setup();
    const { lines, log } = captureLog();
    await expect(
      pmGenerateJob.run({ db: fresh.db, now: new Date('2026-12-01T08:00:00Z'), log }),
    ).rejects.toThrow('1 PM schedule(s) failed');
    expect(await workOrdersOf(broken.schedule.id)).toEqual([]);
    expect((await scheduleRow(broken.schedule.id)).next_due_on).toBe('2026-12-01');
    expect(await workOrdersOf(healthy.schedule.id)).toHaveLength(1);
    const failure = lines.find((l) => l.msg === 'PM schedule failed');
    expect(failure).toMatchObject({ level: 'error', obj: { pm_schedule_id: broken.schedule.id } });
    expect(lines).toContainEqual({
      level: 'info',
      obj: { generated: 1 },
      msg: 'PM work generated',
    });
  });

  test('through the scheduler: job_state records the run', async () => {
    const { schedule } = await setup();
    const { log } = captureLog();
    await createScheduler({
      db: fresh.db,
      jobs: [pmGenerateJob],
      now: () => new Date('2026-12-01T08:00:00Z'),
    }).tick(log);
    expect(await workOrdersOf(schedule.id)).toHaveLength(1);
    const state = await fresh.db
      .selectFrom('job_state')
      .selectAll()
      .where('job_name', '=', 'pm.generate')
      .executeTakeFirstOrThrow();
    expect(state.last_status).toBe('succeeded');
  });
});

describe('pm.generate time travel across DST (Europe/Rome)', () => {
  for (const [label, from, to] of [
    ['spring forward', '2026-03-26T12:00:00Z', '2026-04-02T12:00:00Z'],
    ['fall back', '2026-10-22T12:00:00Z', '2026-10-29T12:00:00Z'],
  ] as const) {
    test(`${label}: a daily schedule gets one WO per local day, right after local midnight`, async () => {
      const firstDay = addDays(from.slice(0, 10), 1);
      const { schedule } = await setup({
        interval_unit: 'days',
        interval_count: 1,
        anchor_on: firstDay,
        next_due_on: firstDay,
      });
      const created: { due: string; at: Date }[] = [];
      for (let at = Date.parse(from); at < Date.parse(to); at += 15 * 60 * 1000) {
        await run(new Date(at));
        const wos = await workOrdersOf(schedule.id);
        for (const wo of wos.filter((w) => !created.some((c) => c.due === w.due_key))) {
          created.push({ due: wo.due_key as string, at: wo.created_at });
          // Done at once, so the next day is never blocked.
          await fresh.db
            .updateTable('work_orders')
            .set({ status: 'completed' })
            .where('id', '=', wo.id)
            .execute();
        }
      }
      expect(created.map((c) => c.due)).toEqual(
        Array.from({ length: 7 }, (_, i) => addDays(firstDay, i)),
      );
      for (const c of created) {
        // Created on its own day in Rome, in the first quarter hour after midnight.
        expect(siteToday(c.at, 'Europe/Rome')).toBe(c.due);
        expect(siteToday(new Date(c.at.getTime() - 15 * 60 * 1000), 'Europe/Rome')).toBe(
          addDays(c.due, -1),
        );
      }
    });
  }
});
