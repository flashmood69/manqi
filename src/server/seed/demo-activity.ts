// Demo users and activity for `manqi seed --with-activity` (DECISIONS B-113): one account per
// role and site, and enough work for each of them to explore ManQI on a fresh test
// installation: work orders in every status, requests, PM templates and schedules, spare parts
// with stock, sensors with two days of readings and rules. Every name and address is invented.
//
// Runs on top of the demo plant (`loadDemoPlant`). Everything goes through the same services as
// the API, as the demo users themselves, so permissions, the state machine, completion rules,
// audit events and notifications all apply. The actions are back-dated with `ctx.now` to give
// the work a history. The services open their own transactions, so a failure part way leaves
// part of the demo: the installation is a throw-away test one, and is recreated.

import { randomBytes } from 'node:crypto';
import { DEFAULT_IOT_SETTINGS } from '../../shared/domain/ingest.ts';
import { newId } from '../../shared/ids.ts';
import type { SessionUser } from '../../shared/schemas/auth.ts';
import type { ReadingSet } from '../../shared/schemas/ingest.ts';
import type { LookupCategory } from '../../shared/schemas/lookups.ts';
import type { WoPriority } from '../../shared/schemas/work-orders.ts';
import type { Db } from '../db/connection.ts';
import { ingest } from '../ingest/ingest.ts';
import { hashPassword } from '../modules/auth/service.ts';
import { setAssetPart } from '../modules/inventory/asset-parts.ts';
import { createStockMovement, recordWoPartMovement } from '../modules/inventory/movements.ts';
import { createPart, setPartStock } from '../modules/inventory/parts.ts';
import { createPmSchedule } from '../modules/pm/schedules.ts';
import { createPmTemplate } from '../modules/pm/templates.ts';
import { convertRequest, createRequest, rejectRequest } from '../modules/requests/service.ts';
import { createRule } from '../modules/rules/service.ts';
import { createSensor } from '../modules/sensors/service.ts';
import { createUser } from '../modules/users/service.ts';
import { addChecklistItem, setChecklistResult } from '../modules/workorders/checklist.ts';
import { addNote, logLabor } from '../modules/workorders/events.ts';
import { createWorkOrder, transitionWorkOrder } from '../modules/workorders/service.ts';

type DemoRole = SessionUser['role'];

type DemoAccount = { key: string; email: string; name: string; role: DemoRole; sites: string[] };

/** The demo accounts; `sites` are demo site codes (admins are global). */
export const DEMO_ACCOUNTS: DemoAccount[] = [
  { key: 'admin', email: 'admin@example.com', name: 'Ada Admin', role: 'admin', sites: [] },
  {
    key: 'mgrRv',
    email: 'manager.riverside@example.com',
    name: 'Marta Conti',
    role: 'manager',
    sites: ['RIVERSIDE'],
  },
  {
    key: 'mgrHs',
    email: 'manager.hillside@example.com',
    name: 'Jonas Weber',
    role: 'manager',
    sites: ['HILLSIDE'],
  },
  {
    key: 'techRv',
    email: 'tech.riverside@example.com',
    name: 'Luca Bianchi',
    role: 'technician',
    sites: ['RIVERSIDE'],
  },
  {
    key: 'techRv2',
    email: 'tech2.riverside@example.com',
    name: 'Sara Neri',
    role: 'technician',
    sites: ['RIVERSIDE'],
  },
  {
    key: 'techHs',
    email: 'tech.hillside@example.com',
    name: 'Tim Becker',
    role: 'technician',
    sites: ['HILLSIDE'],
  },
  {
    key: 'req',
    email: 'requester@example.com',
    name: 'Paula Reyes',
    role: 'requester',
    sites: ['RIVERSIDE', 'HILLSIDE'],
  },
];

export type ActivityResult =
  | {
      loaded: true;
      /** The one password of every demo account, shown once. */
      password: string;
      accounts: Array<{ email: string; name: string; role: DemoRole; sites: string[] }>;
      work_orders: number;
      requests: number;
      pm_schedules: number;
      parts: number;
      sensors: number;
    }
  | { loaded: false; reason: string };

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Loads the demo activity; see the file comment. `now` is the CLI's clock. */
export async function loadDemoActivity(db: Db, now: Date): Promise<ActivityResult> {
  // ── Preconditions ───────────────────────────────────────────────
  const sites = await db
    .selectFrom('sites')
    .select(['id', 'code'])
    .where('code', 'in', ['RIVERSIDE', 'HILLSIDE'])
    .where('archived_at', 'is', null)
    .execute();
  if (sites.length !== 2) return { loaded: false, reason: 'the demo plant is not loaded' };
  const anyWo = await db.selectFrom('work_orders').select('id').limit(1).executeTakeFirst();
  if (anyWo) return { loaded: false, reason: 'the installation already has work orders' };
  const taken = await db
    .selectFrom('users')
    .select('email')
    .where(
      'email',
      'in',
      DEMO_ACCOUNTS.map((a) => a.email),
    )
    .executeTakeFirst();
  if (taken) return { loaded: false, reason: `a user ${taken.email} exists` };

  const siteId = (code: string) => {
    const found = sites.find((s) => s.code === code);
    if (!found) throw new Error(`demo data: no site ${code}`);
    return found.id;
  };
  const assetRows = await db.selectFrom('assets').select(['id', 'code']).execute();
  const assetId = (code: string) => {
    const found = assetRows.find((a) => a.code === code);
    if (!found) throw new Error(`demo data: no asset ${code}`);
    return found.id;
  };
  const lookupRows = await db
    .selectFrom('lookups')
    .select(['id', 'category', 'code'])
    .where('archived_at', 'is', null)
    .execute();
  const lookupId = (category: LookupCategory, code: string) => {
    const found = lookupRows.find((l) => l.category === category && l.code === code);
    if (!found) throw new Error(`demo data: no ${category} lookup ${code}`);
    return found.id;
  };

  // Clock helpers: `ago(2, 9)` is two days before `now` at hour 9 of that UTC day.
  const ago = (days: number, hour?: number): Date => {
    const d = new Date(now.getTime() - days * DAY_MS);
    if (hour !== undefined) d.setUTCHours(hour, 0, 0, 0);
    return d.getTime() > now.getTime() ? new Date(now.getTime() - 60_000) : d;
  };
  const day = (offset: number): string =>
    new Date(now.getTime() + offset * DAY_MS).toISOString().slice(0, 10);

  // ── Accounts ────────────────────────────────────────────────────
  // 20 URL-safe characters (15 random bytes), above the 12-character minimum.
  const password = randomBytes(15).toString('base64url');
  const passwordHash = await hashPassword(password);
  const users = new Map<string, SessionUser>();
  await db.transaction().execute(async (trx) => {
    for (const account of DEMO_ACCOUNTS) {
      const siteIds = account.sites.map(siteId);
      const { id } = await createUser(
        trx,
        { now: ago(30), actor: { type: 'system' } },
        {
          email: account.email,
          name: account.name,
          role: account.role,
          password_hash: passwordHash,
          is_password_temporary: false,
          site_ids: siteIds,
        },
        { via: 'seed' },
      );
      users.set(account.key, {
        id,
        email: account.email,
        name: account.name,
        role: account.role,
        site_ids: account.role === 'admin' ? [] : siteIds,
        is_password_temporary: false,
      });
    }
  });
  const user = (key: string): SessionUser => users.get(key) as SessionUser;
  /** The context of `key` acting at `at`. */
  const as = (key: string, at: Date) => ({ db, now: at, user: user(key) });

  const rv = siteId('RIVERSIDE');
  const hs = siteId('HILLSIDE');
  const category = (code: string) => lookupId('work_category', code);

  // ── Spare parts ─────────────────────────────────────────────────
  type DemoPart = {
    code: string;
    name: string;
    unit: string;
    stock: Array<{ site: string; received: number; reorder: number | null }>;
    assets: string[];
  };
  const demoParts: DemoPart[] = [
    {
      code: 'BRG-6205',
      name: 'Ball bearing 6205-2RS',
      unit: 'PCS',
      stock: [{ site: rv, received: 6, reorder: 4 }],
      assets: ['RV-CWP-01', 'RV-CWP-02'],
    },
    {
      code: 'SEAL-GB-40',
      name: 'Gearbox oil seal 40 mm',
      unit: 'PCS',
      stock: [{ site: rv, received: 1, reorder: 2 }],
      assets: ['RV-L1-MIX-GB'],
    },
    {
      code: 'SNS-PE-18',
      name: 'Photoelectric sensor M18',
      unit: 'PCS',
      stock: [{ site: rv, received: 0, reorder: 1 }],
      assets: ['RV-L2-LAB'],
    },
    {
      code: 'FLT-G4-592',
      name: 'Air filter G4 592×592',
      unit: 'PCS',
      stock: [
        { site: rv, received: 12, reorder: 4 },
        { site: hs, received: 3, reorder: 4 },
      ],
      assets: ['RV-AHU-01', 'RV-AHU-02', 'HS-AHU-01'],
    },
    {
      code: 'OIL-HV-68',
      name: 'Hydraulic oil ISO VG 68',
      unit: 'L',
      stock: [
        { site: rv, received: 40, reorder: 20 },
        { site: hs, received: 60, reorder: 20 },
      ],
      assets: ['HS-FL-01', 'HS-FL-02', 'HS-FL-03', 'HS-FL-04'],
    },
  ];
  const partId = new Map<string, string>();
  for (const p of demoParts) {
    const part = await createPart(as('admin', ago(28, 8)), {
      op_id: newId(),
      code: p.code,
      name: p.name,
      unit_id: lookupId('unit', p.unit),
    });
    partId.set(p.code, part.id);
    for (const s of p.stock) {
      const manager = s.site === rv ? 'mgrRv' : 'mgrHs';
      await setPartStock(as(manager, ago(28, 9)), part.id, s.site, { reorder_point: s.reorder });
      if (s.received > 0) {
        await createStockMovement(as(manager, ago(27, 10)), part.id, {
          op_id: newId(),
          site_id: s.site,
          movement_type: 'receive',
          quantity: s.received,
        });
      }
    }
    for (const code of p.assets) {
      await setAssetPart(as('admin', ago(28, 9)), assetId(code), part.id, { linked: true });
    }
  }
  const part = (code: string) => partId.get(code) as string;

  // ── Work orders ─────────────────────────────────────────────────
  type Planned = {
    by: string;
    at: Date;
    site: string;
    asset: string;
    category: string;
    title: string;
    description: string;
    priority?: WoPriority;
    assignee?: string;
    due?: string;
    estimate?: number;
    steps?: Array<[label: string, required: boolean]>;
  };
  let workOrders = 0;
  /** Creates a WO as `by` (planning fields only for those who plan) and its checklist. */
  const plan = async (wo: Planned) => {
    const planner = user(wo.by).role !== 'technician';
    const created = await createWorkOrder(as(wo.by, wo.at), {
      op_id: newId(),
      site_id: wo.site,
      asset_id: assetId(wo.asset),
      category_id: category(wo.category),
      kind: 'corrective',
      title: wo.title,
      description: wo.description,
      parent_wo_id: null,
      ...(planner
        ? {
            priority: wo.priority ?? 'medium',
            assignee_id: wo.assignee ? user(wo.assignee).id : null,
            due_on: wo.due ?? null,
            estimated_minutes: wo.estimate ?? null,
          }
        : {}),
    });
    workOrders++;
    const items: string[] = [];
    for (const [label, required] of wo.steps ?? []) {
      const item = await addChecklistItem(as(wo.by, wo.at), created.id, {
        op_id: newId(),
        label,
        is_required: required,
      });
      items.push(item.id);
    }
    return { id: created.id, items };
  };
  const transition = (
    key: string,
    at: Date,
    id: string,
    name: 'start' | 'hold' | 'resume' | 'complete' | 'verify' | 'cancel',
    extra: Record<string, string> = {},
  ) => transitionWorkOrder(as(key, at), id, { op_id: newId(), transition: name, ...extra });
  const note = (key: string, at: Date, id: string, body: string) =>
    addNote(as(key, at), id, { op_id: newId(), body });
  const labor = (key: string, at: Date, id: string, minutes: number, craft: string) =>
    logLabor(as(key, at), id, {
      op_id: newId(),
      minutes,
      labor_category_id: lookupId('labor_category', craft),
    });
  const checkAll = async (key: string, at: Date, id: string, items: string[]) => {
    for (const item of items) {
      await setChecklistResult(as(key, at), id, item, { op_id: newId(), result: 'ok' });
    }
  };
  const failure = (problem: string, cause: string, remedy: string) => ({
    failure_problem_id: lookupId('failure_problem', problem),
    failure_cause_id: lookupId('failure_cause', cause),
    failure_remedy_id: lookupId('failure_remedy', remedy),
  });

  // Verified: conveyor belt realigned last week.
  {
    const wo = await plan({
      by: 'mgrRv',
      at: ago(9, 7),
      site: rv,
      asset: 'RV-L1-CV1',
      category: 'MECHANICAL',
      title: 'Conveyor belt runs off to the left',
      description: 'Belt edge rubs on the frame at the tail pulley. Check tracking and tension.',
      priority: 'high',
      assignee: 'techRv',
      due: day(-7),
      estimate: 90,
      steps: [
        ['Lock out the conveyor', true],
        ['Check belt tension', true],
        ['Adjust tail pulley tracking', true],
        ['Test run 10 minutes', false],
      ],
    });
    await transition('techRv', ago(8, 8), wo.id, 'start');
    await checkAll('techRv', ago(8, 9), wo.id, wo.items);
    await labor('techRv', ago(8, 9), wo.id, 75, 'MECHANIC');
    await note('techRv', ago(8, 9), wo.id, 'Tail pulley was 4 mm out of line. Realigned.');
    await transition(
      'techRv',
      ago(8, 10),
      wo.id,
      'complete',
      failure('VIBRATION', 'MISALIGNMENT', 'ADJUST'),
    );
    await transition('mgrRv', ago(7, 8), wo.id, 'verify');
  }

  // Completed, waiting for verification: noisy pump bearing replaced, parts used.
  {
    const wo = await plan({
      by: 'mgrRv',
      at: ago(4, 7),
      site: rv,
      asset: 'RV-CWP-01',
      category: 'MECHANICAL',
      title: 'Cooling water pump 1: noisy bearing',
      description: 'Grinding noise from the drive end. Replace the bearings.',
      priority: 'high',
      assignee: 'techRv2',
      due: day(-2),
      estimate: 180,
      steps: [
        ['Isolate pump and drain', true],
        ['Replace drive-end bearings', true],
        ['Check alignment after assembly', true],
      ],
    });
    await transition('techRv2', ago(3, 8), wo.id, 'start');
    await recordWoPartMovement(as('techRv2', ago(3, 10)), wo.id, {
      op_id: newId(),
      part_id: part('BRG-6205'),
      movement_type: 'consume',
      quantity: 2,
    });
    await checkAll('techRv2', ago(3, 11), wo.id, wo.items);
    await labor('techRv2', ago(3, 11), wo.id, 150, 'MECHANIC');
    await transition('techRv2', ago(3, 12), wo.id, 'complete', failure('NOISE', 'WEAR', 'REPLACE'));
  }

  // In progress: gearbox oil seal.
  {
    const wo = await plan({
      by: 'mgrRv',
      at: ago(2, 7),
      site: rv,
      asset: 'RV-L1-MIX-GB',
      category: 'MECHANICAL',
      title: 'Mixer gearbox leaks oil',
      description: 'Oil drops under the gearbox at the output shaft. Replace the oil seal.',
      priority: 'medium',
      assignee: 'techRv',
      due: day(2),
      estimate: 120,
      steps: [
        ['Drain gearbox oil', true],
        ['Replace output shaft seal', true],
        ['Refill with oil and check level', true],
      ],
    });
    await transition('techRv', ago(0, 7), wo.id, 'start');
    await note(
      'techRv',
      ago(0, 8),
      wo.id,
      'Seal is hard and cracked. Taking the spare from stock.',
    );
    await labor('techRv', ago(0, 8), wo.id, 45, 'MECHANIC');
  }

  // On hold for parts: labeller sensor, none in stock.
  {
    const wo = await plan({
      by: 'mgrRv',
      at: ago(3, 13),
      site: rv,
      asset: 'RV-L2-LAB',
      category: 'ELECTRICAL',
      title: 'Labeller misses labels',
      description: 'About one bottle in fifty goes through without a label.',
      priority: 'medium',
      assignee: 'techRv2',
      due: day(5),
      estimate: 60,
    });
    await transition('techRv2', ago(2, 9), wo.id, 'start');
    await note(
      'techRv2',
      ago(2, 10),
      wo.id,
      'Label sensor M18 gives no signal. No spare in stock.',
    );
    await labor('techRv2', ago(2, 10), wo.id, 40, 'ELECTRICIAN');
    await transition('techRv2', ago(2, 10), wo.id, 'hold', { hold_reason: 'parts' });
  }

  // Open and overdue: fire alarm panel.
  await plan({
    by: 'mgrRv',
    at: ago(6, 9),
    site: rv,
    asset: 'RV-FAP-01',
    category: 'ELECTRICAL',
    title: 'Fire alarm panel shows battery fault',
    description: 'The panel reports a standby battery fault. Test and replace the batteries.',
    priority: 'critical',
    assignee: 'techRv',
    due: day(-2),
    estimate: 60,
    steps: [
      ['Inform the safety officer before work', true],
      ['Measure battery voltage under load', true],
      ['Replace batteries if below 12 V', false],
    ],
  });

  // Open, assigned, due tomorrow: compressor 2 (degraded).
  await plan({
    by: 'mgrRv',
    at: ago(1, 10),
    site: rv,
    asset: 'RV-CMP-02',
    category: 'MECHANICAL',
    title: 'Compressor 2 runs hot and loses pressure',
    description: 'Outlet temperature keeps rising. Check cooler, oil level and inlet filter.',
    priority: 'high',
    assignee: 'techRv',
    due: day(1),
    estimate: 120,
    steps: [
      ['Check oil level', true],
      ['Clean the cooler fins', true],
      ['Replace inlet filter', false],
    ],
  });

  // Open, unassigned: reported by a technician (no planning fields).
  await plan({
    by: 'techRv2',
    at: ago(0, 6),
    site: rv,
    asset: 'RV-L2-PAL',
    category: 'MECHANICAL',
    title: 'Palletiser squeaks on the lift',
    description: 'Loud squeak each time the lift goes up. Probably needs grease.',
  });

  // Cancelled: a duplicate.
  {
    const wo = await plan({
      by: 'mgrRv',
      at: ago(5, 9),
      site: rv,
      asset: 'RV-LIFT-01',
      category: 'BUILDING',
      title: 'Lift door noise',
      description: 'Door makes a noise when closing.',
      priority: 'low',
    });
    await transition('mgrRv', ago(5, 11), wo.id, 'cancel', {
      reason: 'Duplicate: the lift contractor already has this job.',
    });
  }

  // Hillside: verified charger repair, a forklift in progress, a dock door open.
  {
    const wo = await plan({
      by: 'mgrHs',
      at: ago(12, 7),
      site: hs,
      asset: 'HS-CHG-02',
      category: 'ELECTRICAL',
      title: 'Battery charger 2 trips the breaker',
      description: 'Breaker trips a few minutes after a battery is connected.',
      priority: 'high',
      assignee: 'techHs',
      due: day(-10),
      estimate: 90,
    });
    await transition('techHs', ago(11, 8), wo.id, 'start');
    await labor('techHs', ago(11, 10), wo.id, 110, 'ELECTRICIAN');
    await note('techHs', ago(11, 10), wo.id, 'Loose terminal on the input contactor. Tightened.');
    await transition(
      'techHs',
      ago(11, 10),
      wo.id,
      'complete',
      failure('TRIP', 'ELECTRICAL', 'REPAIR'),
    );
    await transition('mgrHs', ago(10, 9), wo.id, 'verify');
  }
  {
    const wo = await plan({
      by: 'mgrHs',
      at: ago(1, 7),
      site: hs,
      asset: 'HS-FL-03',
      category: 'MECHANICAL',
      title: 'Forklift 3: hydraulic leak at the mast',
      description: 'Oil on the floor under the mast. Truck taken out of service.',
      priority: 'high',
      assignee: 'techHs',
      due: day(1),
      estimate: 180,
    });
    await transition('techHs', ago(0, 7), wo.id, 'start');
    await recordWoPartMovement(as('techHs', ago(0, 8)), wo.id, {
      op_id: newId(),
      part_id: part('OIL-HV-68'),
      movement_type: 'consume',
      quantity: 8,
    });
    await labor('techHs', ago(0, 8), wo.id, 60, 'MECHANIC');
  }
  await plan({
    by: 'mgrHs',
    at: ago(0, 6),
    site: hs,
    asset: 'HS-DOOR-03',
    category: 'BUILDING',
    title: 'Dock door 3 does not open',
    description: 'Motor hums but the door does not move. Dock 3 is blocked.',
    priority: 'critical',
    assignee: 'techHs',
    due: day(0),
    estimate: 120,
  });

  // ── Requests ────────────────────────────────────────────────────
  let requests = 0;
  const request = async (at: Date, site: string, asset: string, cat: string, text: string) => {
    requests++;
    return createRequest(as('req', at), {
      op_id: newId(),
      site_id: site,
      asset_id: assetId(asset),
      category_id: category(cat),
      description: text,
    });
  };
  const leak = await request(
    ago(2, 12),
    rv,
    'RV-DW-01',
    'PLUMBING',
    'Water on the kitchen floor under the dishwasher.\nIt starts after every wash cycle.',
  );
  await convertRequest(as('mgrRv', ago(2, 14)), leak.id, {
    op_id: newId(),
    title: 'Dishwasher leaks after each cycle',
    priority: 'medium',
  });
  workOrders++;
  const cold = await request(
    ago(4, 9),
    hs,
    'HS-AHU-01',
    'HVAC',
    'The office is too warm in the afternoon.',
  );
  await rejectRequest(as('mgrHs', ago(4, 11)), cold.id, {
    reason: 'Set points are managed by facility services; ticket forwarded to them.',
  });
  await request(
    ago(0, 8),
    rv,
    'RV-GATE-01',
    'BUILDING',
    'The main gate closes very slowly and stops half way twice a day.',
  );

  // ── Preventive maintenance ──────────────────────────────────────
  const template = async (
    name: string,
    description: string,
    minutes: number,
    steps: Array<[string, boolean]>,
  ) =>
    createPmTemplate(as('admin', ago(29, 8)), {
      op_id: newId(),
      name,
      description,
      estimated_minutes: minutes,
      checklist: steps.map(([label, is_required]) => ({ label, is_required })),
    });
  const compressorService = await template(
    'Compressor monthly service',
    'Monthly service of a screw compressor.',
    90,
    [
      ['Drain condensate', true],
      ['Check oil level and top up', true],
      ['Clean inlet filter', true],
      ['Check belt tension', false],
    ],
  );
  const fireTest = await template(
    'Fire alarm quarterly test',
    'Quarterly test of the fire alarm system with the safety officer.',
    120,
    [
      ['Inform the alarm receiving centre', true],
      ['Test one detector per zone', true],
      ['Test sounders', true],
      ['Record the test in the logbook', true],
    ],
  );
  const filterChange = await template(
    'Air handling unit filter change',
    'Replace the filters and check the fan belt.',
    60,
    [
      ['Replace G4 filters', true],
      ['Check fan belt', false],
      ['Record differential pressure', false],
    ],
  );
  const forkliftService = await template(
    'Forklift 250-hour service',
    'Service every 250 operating hours.',
    120,
    [
      ['Check hydraulic oil level', true],
      ['Grease mast and chains', true],
      ['Check brakes', true],
      ['Check tyres', false],
    ],
  );

  // Sensors first: the forklift's hour meter drives a meter schedule.
  let sensors = 0;
  const sensor = async (asset: string, key: string, unit: string, kind: 'gauge' | 'counter') => {
    sensors++;
    return createSensor(as('admin', ago(20, 8)), assetId(asset), {
      op_id: newId(),
      sensor_key: key,
      unit,
      kind,
    });
  };
  const cmpTemp = await sensor('RV-CMP-02', 'temperature', '°C', 'gauge');
  const pumpPressure = await sensor('RV-CWP-01', 'pressure', 'bar', 'gauge');
  const flHours = await sensor('HS-FL-01', 'hours', 'h', 'counter');

  let pmSchedules = 0;
  const calendar = async (
    asset: string,
    templateId: string,
    months: number,
    anchor: string,
    lead: number,
    assignee: string | null,
  ) => {
    pmSchedules++;
    const manager = asset.startsWith('HS-') ? 'mgrHs' : 'mgrRv';
    return createPmSchedule(as(manager, ago(25, 9)), {
      op_id: newId(),
      trigger_type: 'calendar',
      asset_id: assetId(asset),
      template_id: templateId,
      recurrence: 'fixed',
      interval_count: months,
      interval_unit: 'months',
      anchor_on: anchor,
      lead_days: lead,
      priority: 'medium',
      assignee_id: assignee ? user(assignee).id : null,
    });
  };
  // Due within their lead time: the PM job generates their work orders at the first start.
  await calendar('RV-CMP-01', compressorService.id, 1, day(3), 7, 'techRv');
  await calendar('RV-CMP-02', compressorService.id, 1, day(5), 7, 'techRv');
  await calendar('RV-AHU-01', filterChange.id, 3, day(6), 14, 'techRv2');
  await calendar('HS-AHU-01', filterChange.id, 3, day(10), 14, 'techHs');
  // Later in the year: they show in the forecast.
  await calendar('RV-FAP-01', fireTest.id, 3, day(40), 14, null);
  await calendar('RV-AHU-02', filterChange.id, 3, day(60), 14, 'techRv2');

  // ── Readings and rules ──────────────────────────────────────────
  // Rules before the readings: the compressor's temperature climbs through its threshold in
  // the last hours, so the rule fires, raising an alert and a work order.
  await createRule(as('mgrRv', ago(20, 9)), cmpTemp.id, {
    op_id: newId(),
    name: 'Compressor 2 outlet too hot',
    operator: '>',
    threshold: 95,
    duration_s: 0,
    hysteresis: 3,
    action: 'alert_wo',
    wo_priority: 'high',
    pm_template_id: null,
    is_active: true,
  });
  await createRule(as('mgrRv', ago(20, 9)), pumpPressure.id, {
    op_id: newId(),
    name: 'Cooling water pressure low',
    operator: '<',
    threshold: 1.5,
    duration_s: 300,
    hysteresis: 0.1,
    action: 'alert',
    wo_priority: null,
    pm_template_id: null,
    is_active: true,
  });

  // 48 hours of readings every 30 minutes, the newest a minute before `now`.
  const STEPS = 96;
  const sets: ReadingSet[] = [];
  let hours = 1180;
  for (let i = STEPS; i >= 1; i--) {
    const at = new Date(now.getTime() - 60_000 - (i - 1) * 30 * 60_000);
    const wave = Math.sin(((at.getUTCHours() + at.getUTCMinutes() / 60) / 24) * 2 * Math.PI);
    // Normal around 82 °C, climbing over the last six hours to about 99 °C.
    const climb = i <= 12 ? (12 - i + 1) * 1.4 : 0;
    const temp = 82 + wave * 3 + climb;
    const pressure = 2.4 + wave * 0.15;
    // Two-shift operation: the forklift runs 06:00–22:00 UTC.
    const h = at.getUTCHours();
    if (h >= 6 && h < 22) hours += 0.5;
    sets.push(
      { asset: 'RV-CMP-02', at: at.toISOString(), readings: { temperature: round(temp, 1) } },
      { asset: 'RV-CWP-01', at: at.toISOString(), readings: { pressure: round(pressure, 2) } },
      { asset: 'HS-FL-01', at: at.toISOString(), readings: { hours: round(hours, 1) } },
    );
  }
  // At most 500 readings per call, as for the API.
  for (let i = 0; i < sets.length; i += 450) {
    await ingest(
      { db, now, settings: DEFAULT_IOT_SETTINGS },
      { site_ids: null },
      sets.slice(i, i + 450),
    );
  }
  // The forklift's next service is due 40 hours from now.
  pmSchedules++;
  await createPmSchedule(as('mgrHs', now), {
    op_id: newId(),
    trigger_type: 'meter',
    asset_id: assetId('HS-FL-01'),
    template_id: forkliftService.id,
    recurrence: 'floating',
    sensor_id: flHours.id,
    meter_interval: 250,
    next_due_value: Math.ceil(hours / 10) * 10 + 40,
    priority: 'medium',
    assignee_id: user('techHs').id,
  });

  return {
    loaded: true,
    password,
    accounts: DEMO_ACCOUNTS.map((a) => ({
      email: a.email,
      name: a.name,
      role: a.role,
      sites: a.sites,
    })),
    work_orders: workOrders,
    requests,
    pm_schedules: pmSchedules,
    parts: demoParts.length,
    sensors,
  };
}

function round(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}
