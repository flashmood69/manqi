// Demo users and activity (`manqi seed --with-activity`, DECISIONS B-113).

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { verifyPassword } from '../../src/server/modules/auth/service.ts';
import { DEMO_ACCOUNTS, loadDemoActivity } from '../../src/server/seed/demo-activity.ts';
import { loadDemoPlant } from '../../src/server/seed/demo-plant.ts';
import { insertUser } from '../factories.ts';
import { createMigratedDatabase, type FreshDatabase } from '../helpers/testDatabase.ts';

const NOW = new Date('2026-12-21T15:30:00.000Z');

let fresh: FreshDatabase;
beforeEach(async () => {
  fresh = await createMigratedDatabase();
});
afterEach(() => fresh.drop());

describe('loadDemoActivity', () => {
  test('loads an account per role and work for each of them', async () => {
    await loadDemoPlant(fresh.db, NOW);
    const result = await loadDemoActivity(fresh.db, NOW);
    if (!result.loaded) throw new Error(result.reason);
    expect(result.password).toHaveLength(20);

    // Accounts: every role, signed in with the one password, nothing to change first.
    const users = await fresh.db.selectFrom('users').selectAll().orderBy('email').execute();
    expect(users.map((u) => u.email).sort()).toEqual(DEMO_ACCOUNTS.map((a) => a.email).sort());
    expect(new Set(users.map((u) => u.role))).toEqual(
      new Set(['admin', 'manager', 'technician', 'requester']),
    );
    for (const u of users) {
      expect(u.is_password_temporary).toBe(false);
      expect(await verifyPassword(result.password, u.password_hash)).toBe(true);
    }
    const tech = users.find((u) => u.email === 'tech.hillside@example.com');
    const techSites = await fresh.db
      .selectFrom('user_sites as us')
      .innerJoin('sites as s', 's.id', 'us.site_id')
      .select('s.code')
      .where('us.user_id', '=', tech?.id as string)
      .execute();
    expect(techSites.map((s) => s.code)).toEqual(['HILLSIDE']);

    // Work orders in every status, one raised by the compressor rule.
    const wos = await fresh.db.selectFrom('work_orders').selectAll().execute();
    expect(new Set(wos.map((w) => w.status))).toEqual(
      new Set(['open', 'in_progress', 'on_hold', 'completed', 'verified', 'cancelled']),
    );
    expect(wos.length).toBe(result.work_orders + 1);
    const alerts = await fresh.db.selectFrom('alerts').selectAll().execute();
    expect(alerts).toHaveLength(1);

    // Requests: converted, rejected and one waiting for review.
    const requests = await fresh.db.selectFrom('work_requests').select('status').execute();
    expect(requests.map((r) => r.status).sort()).toEqual(['converted', 'new', 'rejected']);

    // Stock follows the movements: 6 bearings received, 2 used.
    const bearing = await fresh.db
      .selectFrom('part_stock as ps')
      .innerJoin('parts as p', 'p.id', 'ps.part_id')
      .select('ps.on_hand')
      .where('p.code', '=', 'BRG-6205')
      .executeTakeFirstOrThrow();
    expect(Number(bearing.on_hand)).toBe(4);

    // PM schedules (calendar and meter), sensors with readings.
    expect(await fresh.db.selectFrom('pm_schedules').select('id').execute()).toHaveLength(
      result.pm_schedules,
    );
    const sensors = await fresh.db.selectFrom('sensors').select('last_value').execute();
    expect(sensors).toHaveLength(3);
    expect(sensors.every((s) => s.last_value !== null)).toBe(true);

    // Audited as the demo users themselves, never after `now`.
    const latest = await fresh.db
      .selectFrom('audit_events')
      .select((eb) => eb.fn.max('occurred_at').as('at'))
      .executeTakeFirstOrThrow();
    expect(new Date(latest.at as Date).getTime()).toBeLessThanOrEqual(NOW.getTime());
    const actors = await fresh.db
      .selectFrom('audit_events')
      .select('actor_id')
      .distinct()
      .where('actor_type', '=', 'user')
      .execute();
    expect(actors.length).toBeGreaterThanOrEqual(6);
  });

  test('needs the demo plant', async () => {
    expect(await loadDemoActivity(fresh.db, NOW)).toEqual({
      loaded: false,
      reason: 'the demo plant is not loaded',
    });
  });

  test('loads nothing a second time', async () => {
    await loadDemoPlant(fresh.db, NOW);
    expect((await loadDemoActivity(fresh.db, NOW)).loaded).toBe(true);
    const before = await fresh.db.selectFrom('audit_events').select('id').execute();
    expect(await loadDemoActivity(fresh.db, NOW)).toEqual({
      loaded: false,
      reason: 'the installation already has work orders',
    });
    expect(await fresh.db.selectFrom('audit_events').select('id').execute()).toHaveLength(
      before.length,
    );
  });

  test('refuses when a demo email is taken', async () => {
    await loadDemoPlant(fresh.db, NOW);
    await insertUser(fresh.db, { email: 'admin@example.com' });
    expect(await loadDemoActivity(fresh.db, NOW)).toEqual({
      loaded: false,
      reason: 'a user admin@example.com exists',
    });
  });
});
