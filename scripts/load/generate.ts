// Reference-workload data for the load test (DECISIONS B-104 point 8, ARCHITECTURE §14):
// 5 sites, 100 users, 20,000 assets, 200,000 work orders over 5 years, 300 sensors with 90 days
// of readings at 1 per minute. Everything is invented and seeded: the same seed gives the same
// records (ids and values drawn by PostgreSQL's random() aside).
//
// Rows are written as the app writes them: valid states, same-site references, the timeline
// and audit events of every change, `on_hand` = sum of the stock ledger, PM schedules whose next
// occurrence the `pm.generate` job does not generate yet. Shortcuts (stated in the report):
// ids are UUIDv7 of the generation time, not of `created_at`; audit rows send no NOTIFY; PM work
// is created at UTC midnight of its generation day, not the site's; sensors are gauges only (no
// meter PM); no rule-generated work orders; backups are switched off.

import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '../../src/server/db/connection.ts';
import type { Database } from '../../src/server/db/schema.ts';
import { runRollup } from '../../src/server/jobs/telemetry.ts';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { DEMO_LOOKUPS, DEMO_TYPES } from '../../src/server/seed/demo-plant.ts';
import { searchText } from '../../src/shared/domain/assets.ts';
import { customFieldsSchema, type FieldDef } from '../../src/shared/domain/custom-fields.ts';
import { isLowStock } from '../../src/shared/domain/inventory.ts';
import {
  addDays,
  fixedOccurrence,
  maxLeadDays,
  type PmRule,
  siteToday,
} from '../../src/shared/domain/pm.ts';
import { newId } from '../../src/shared/ids.ts';
import type { LookupCategory } from '../../src/shared/schemas/lookups.ts';
import type { PmIntervalUnit } from '../../src/shared/schemas/pm.ts';
import type {
  ChecklistResult,
  WoHoldReason,
  WoPriority,
  WoStatus,
} from '../../src/shared/schemas/work-orders.ts';
import { createRandom, type Random } from './random.ts';

// --- The workload (ARCHITECTURE §14) -------------------------------------------------------

export const WORKLOAD = {
  sites: 5,
  assets: 20_000,
  workOrders: 200_000,
  /** About 40 % of the work is generated PM. */
  preventive: 80_000,
  sensors: 300,
  readingDays: 90,
  years: 5,
  parts: 3_000,
} as const;

/** The password of every load-test user: a test value for a throwaway database. */
export const LOAD_PASSWORD = 'load-test-password';

export const LOAD_SITES = [
  { code: 'NORTHWORKS', prefix: 'NW', name: 'North Works', time_zone: 'Europe/Rome' },
  { code: 'SOUTHYARD', prefix: 'SY', name: 'South Yard', time_zone: 'Europe/London' },
  { code: 'EASTMILL', prefix: 'EM', name: 'East Mill', time_zone: 'America/Chicago' },
  { code: 'WESTDEPOT', prefix: 'WD', name: 'West Depot', time_zone: 'Asia/Singapore' },
  { code: 'HARBORPLANT', prefix: 'HP', name: 'Harbor Plant', time_zone: 'Australia/Sydney' },
] as const;

/** Users per site; Admins are global (2). 2 + 5 × (2 + 14) + 18 requesters = 100. */
const MANAGERS_PER_SITE = 2;
const TECHNICIANS_PER_SITE = 14;
const REQUESTERS = [4, 4, 4, 3, 3];

/** The API key of a site's gateway, derived from the seed so a kept database still matches. */
export function loadApiKey(seed: number, siteIndex: number): { prefix: string; key: string } {
  const r = createRandom(seed * 7919 + siteIndex + 1);
  const alnum = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let prefix = '';
  for (let i = 0; i < 8; i += 1) prefix += r.pick([...alnum]);
  let secret = '';
  for (let i = 0; i < 43; i += 1) secret += r.pick([...b64]);
  return { prefix, key: `mq_${prefix}_${secret}` };
}

// --- Plumbing ------------------------------------------------------------------------------

type Row = Record<string, unknown>;
type Table = keyof Database;

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** Multi-row INSERTs below PostgreSQL's 65,535 parameters. */
async function insertRows(db: Db, table: Table, rows: Row[]): Promise<void> {
  const first = rows[0];
  if (!first) return;
  const size = Math.max(1, Math.floor(30_000 / Object.keys(first).length));
  for (let i = 0; i < rows.length; i += size) {
    await db
      .insertInto(table)
      .values(rows.slice(i, i + size) as never)
      .execute();
  }
}

/** Rows collected per table and written in dependency order. */
function createBuffer() {
  const tables = new Map<Table, Row[]>();
  return {
    add(table: Table, row: Row) {
      const rows = tables.get(table);
      if (rows) rows.push(row);
      else tables.set(table, [row]);
    },
    async flush(db: Db, order: readonly Table[]) {
      for (const table of order) {
        const rows = tables.get(table);
        if (rows) await insertRows(db, table, rows);
        tables.delete(table);
      }
      if (tables.size > 0) throw new Error(`Unflushed tables: ${[...tables.keys()].join(', ')}`);
    },
  };
}

type Buffer = ReturnType<typeof createBuffer>;

type Actor = { type: 'user'; id: string } | { type: 'system' };

function auditRow(
  buffer: Buffer,
  at: number,
  actor: Actor,
  action: string,
  entity: { type: string; id: string; site_id: string | null },
  details: Row,
): void {
  buffer.add('audit_events', {
    id: newId(),
    occurred_at: new Date(at),
    actor_type: actor.type,
    actor_id: actor.type === 'system' ? null : actor.id,
    action,
    entity_type: entity.type,
    entity_id: entity.id,
    site_id: entity.site_id,
    details: JSON.stringify(details),
  });
}

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const dayStart = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const woNumber = (n: number): string => `WO-${String(n).padStart(6, '0')}`;

// --- Generation ----------------------------------------------------------------------------

type Site = {
  id: string;
  code: string;
  prefix: string;
  tz: string;
  today: string;
  managers: string[];
  technicians: string[];
  requesters: string[];
  /** Equipment that takes PM (not decommissioned, not archived). */
  equipment: Asset[];
  /** Assets that corrective work is written against. */
  workAssets: Asset[];
  stockedParts: string[];
};

type Asset = {
  id: string;
  site_id: string;
  code: string;
  name: string;
  type_code: string | null;
  category_id: string | null;
  parts: string[];
};

type Lookups = Record<LookupCategory, { id: string; code: string }[]>;

export type GenerateOptions = { seed: number; now: Date; log: (line: string) => void };

export async function generateLoadData(db: Db, options: GenerateOptions): Promise<void> {
  const r = createRandom(options.seed);
  const now = options.now.getTime();
  const start = now - WORKLOAD.years * 365 * DAY;
  const log = options.log;
  const t0 = Date.now();
  const step = (message: string) => log(`  ${message} (${Math.round((Date.now() - t0) / 1000)} s)`);

  const created = new Date(start - 30 * DAY);
  const base = { created_at: created, updated_at: created };

  // Settings: backups off, so the first-tick backup (B-101 d) does not run during the test.
  await db
    .insertInto('settings')
    .values({
      setting_key: 'backup',
      setting_value: JSON.stringify({ enabled: false, time: '02:00', keep: 7, reserve_gb: 2 }),
    })
    .onConflict((oc) => oc.column('setting_key').doNothing())
    .execute();

  // Lookups (the demo vocabulary, invented) and asset types.
  const lookups = {} as Lookups;
  const lookupRows: Row[] = [];
  for (const [category, entries] of Object.entries(DEMO_LOOKUPS) as [
    LookupCategory,
    [string, string][],
  ][]) {
    lookups[category] = entries.map(([code, label], i) => {
      const id = newId();
      lookupRows.push({
        id,
        category,
        code,
        label,
        sort_order: i + 1,
        archived_at: null,
        ...base,
      });
      return { id, code };
    });
  }
  await insertRows(db, 'lookups', lookupRows);
  const lookupId = (category: LookupCategory, code: string) => {
    const found = lookups[category].find((l) => l.code === code);
    if (!found) throw new Error(`No lookup ${category}/${code}`);
    return found.id;
  };

  const types = DEMO_TYPES.map((t) => ({
    id: newId(),
    code: t.code,
    name: t.name,
    fields: t.fields,
    category_id: lookupId('work_category', t.category),
  }));
  await insertRows(
    db,
    'asset_types',
    types.map((t) => ({
      id: t.id,
      code: t.code,
      name: t.name,
      field_defs: JSON.stringify(t.fields),
      default_work_category_id: t.category_id,
      archived_at: null,
      ...base,
    })),
  );

  // Sites and users.
  const passwordHash = await hashPassword(LOAD_PASSWORD);
  const sites: Site[] = LOAD_SITES.map((s) => ({
    id: newId(),
    code: s.code,
    prefix: s.prefix,
    tz: s.time_zone,
    today: siteToday(options.now, s.time_zone),
    managers: [],
    technicians: [],
    requesters: [],
    equipment: [],
    workAssets: [],
    stockedParts: [],
  }));
  await insertRows(
    db,
    'sites',
    sites.map((s, i) => ({
      id: s.id,
      code: s.code,
      name: LOAD_SITES[i]?.name,
      time_zone: s.tz,
      archived_at: null,
      ...base,
    })),
  );

  const users: Row[] = [];
  const userSites: Row[] = [];
  const addUser = (role: string, email: string, name: string, site: Site | null) => {
    const id = newId();
    users.push({
      id,
      email,
      name,
      role,
      password_hash: passwordHash,
      disabled_at: null,
      ...base,
    });
    if (site) userSites.push({ user_id: id, site_id: site.id, created_at: created });
    return id;
  };
  const admins = [1, 2].map((n) =>
    addUser('admin', `load-admin-${n}@example.test`, `Admin ${n}`, null),
  );
  sites.forEach((site, si) => {
    const tag = site.code.toLowerCase();
    for (let n = 1; n <= MANAGERS_PER_SITE; n += 1) {
      site.managers.push(
        addUser(
          'manager',
          `load-manager-${tag}-${n}@example.test`,
          `Manager ${n} ${site.code}`,
          site,
        ),
      );
    }
    for (let n = 1; n <= TECHNICIANS_PER_SITE; n += 1) {
      site.technicians.push(
        addUser(
          'technician',
          `load-tech-${tag}-${String(n).padStart(2, '0')}@example.test`,
          `Technician ${n} ${site.code}`,
          site,
        ),
      );
    }
    for (let n = 1; n <= (REQUESTERS[si] ?? 3); n += 1) {
      site.requesters.push(
        addUser(
          'requester',
          `load-requester-${tag}-${n}@example.test`,
          `Requester ${n} ${site.code}`,
          site,
        ),
      );
    }
  });
  await insertRows(db, 'users', users);
  await insertRows(db, 'user_sites', userSites);

  // API keys: one gateway per site (B-104 point 5).
  const admin = admins[0] ?? '';
  for (const [i, site] of sites.entries()) {
    const { prefix, key } = loadApiKey(options.seed, i);
    const id = newId();
    await db
      .insertInto('api_keys')
      .values({
        id,
        name: `Gateway ${site.code}`,
        prefix,
        key_hash: createHash('sha256').update(key).digest('hex'),
        created_by: admin,
        revoked_at: null,
        last_used_at: null,
        ...base,
      })
      .execute();
    await db.insertInto('api_key_sites').values({ api_key_id: id, site_id: site.id }).execute();
  }
  step('sites, users, lookups, asset types, API keys');

  // --- Assets: per site 4 buildings × 10 areas, 1,300 equipment, the rest components. -----
  const criticality = lookups.criticality.map((l) => l.id);
  const assetRows: Row[] = [];
  const perSite = WORKLOAD.assets / WORKLOAD.sites;
  for (const site of sites) {
    const add = (
      parent: string | null,
      kind: 'location' | 'equipment' | 'component',
      code: string,
      name: string,
      type: (typeof types)[number] | null,
    ): Asset => {
      const status =
        kind === 'location'
          ? 'operational'
          : r.weighted({
              operational: 90,
              degraded: 5,
              down: 2,
              decommissioned: 3,
            });
      const archived = kind === 'component' && r.chance(0.02);
      const custom = type ? customValues(r, type.fields) : {};
      const asset: Asset = {
        id: newId(),
        site_id: site.id,
        code,
        name,
        type_code: type?.code ?? null,
        category_id: type?.category_id ?? null,
        parts: [],
      };
      assetRows.push({
        id: asset.id,
        site_id: site.id,
        parent_id: parent,
        kind,
        type_id: type?.id ?? null,
        code,
        name,
        status,
        criticality_id: kind === 'location' ? null : r.pick(criticality),
        custom_fields: JSON.stringify(custom),
        search_text: searchText(code, name, custom),
        archived_at: archived ? created : null,
        ...base,
      });
      if (kind === 'equipment' && status !== 'decommissioned') site.equipment.push(asset);
      if (kind !== 'location' && !archived) site.workAssets.push(asset);
      return asset;
    };
    const areas: Asset[] = [];
    for (let b = 1; b <= 4; b += 1) {
      const building = add(null, 'location', `${site.prefix}-B${b}`, `Building ${b}`, null);
      for (let a = 1; a <= 10; a += 1) {
        areas.push(
          add(
            building.id,
            'location',
            `${site.prefix}-B${b}-A${String(a).padStart(2, '0')}`,
            `Building ${b} area ${a}`,
            null,
          ),
        );
      }
    }
    const equipment: Asset[] = [];
    for (let n = 1; n <= 1_300; n += 1) {
      const type = r.pick(types);
      equipment.push(
        add(
          r.pick(areas).id,
          'equipment',
          `${site.prefix}-${type.code}-${String(n).padStart(4, '0')}`,
          `${type.name} ${n}`,
          type,
        ),
      );
    }
    const components = perSite - 44 - 1_300;
    for (let n = 1; n <= components; n += 1) {
      const parent = r.pick(equipment);
      add(
        parent.id,
        'component',
        `${site.prefix}-C-${String(n).padStart(5, '0')}`,
        `${r.pick(COMPONENT_NAMES)} of ${parent.name}`,
        null,
      );
    }
  }
  await insertRows(db, 'assets', assetRows);
  step(`${assetRows.length} assets`);

  // --- Parts, stock per site and asset links. -----------------------------------------------
  const units = lookups.unit.map((l) => l.id);
  const partRows: Row[] = [];
  const partCodes = new Map<string, string>();
  const stock = new Map<
    string,
    {
      id: string;
      part_id: string;
      site_id: string;
      reorder: number | null;
      delta: number;
      last: number;
    }
  >();
  const buffer = createBuffer();
  for (let n = 1; n <= WORKLOAD.parts; n += 1) {
    const id = newId();
    const code = `P-${String(n).padStart(5, '0')}`;
    const name = `${r.pick(PART_NAMES)} ${r.int(10, 990)}`;
    partCodes.set(id, code);
    partRows.push({
      id,
      code,
      name,
      unit_id: r.pick(units),
      search_text: `${code}\n${name}`.toLowerCase(),
      archived_at: null,
      ...base,
    });
    auditRow(
      buffer,
      start - 30 * DAY,
      { type: 'user', id: admin },
      'part.create',
      { type: 'part', id, site_id: null },
      { code, name },
    );
    for (const site of sites) {
      if (!r.chance(0.6)) continue;
      const stockId = newId();
      const reorder = r.chance(0.6) ? r.int(1, 10) : null;
      stock.set(`${id}/${site.id}`, {
        id: stockId,
        part_id: id,
        site_id: site.id,
        reorder,
        delta: 0,
        last: start,
      });
      site.stockedParts.push(id);
      auditRow(
        buffer,
        start - 30 * DAY,
        { type: 'user', id: admin },
        'part_stock.create',
        { type: 'part_stock', id: stockId, site_id: site.id },
        { part_id: id, part_code: code, reorder_point: reorder },
      );
    }
  }
  await insertRows(db, 'parts', partRows);
  await insertRows(
    db,
    'part_stock',
    [...stock.values()].map((s) => ({
      id: s.id,
      part_id: s.part_id,
      site_id: s.site_id,
      on_hand: 0,
      reorder_point: s.reorder,
      ...base,
    })),
  );
  const assetParts: Row[] = [];
  for (const site of sites) {
    for (const asset of site.equipment) {
      for (let k = r.int(0, 3); k > 0; k -= 1) {
        const part = r.pick(site.stockedParts);
        if (asset.parts.includes(part)) continue;
        asset.parts.push(part);
        assetParts.push({ asset_id: asset.id, part_id: part, created_at: created });
        auditRow(
          buffer,
          start - 20 * DAY,
          { type: 'user', id: site.managers[0] ?? admin },
          'asset.part_link',
          { type: 'asset', id: asset.id, site_id: site.id },
          { part_id: part, part_code: partCodes.get(part) },
        );
      }
    }
  }
  await insertRows(db, 'asset_parts', assetParts);
  await buffer.flush(db, ['audit_events']);
  step(`${partRows.length} parts, ${stock.size} stock rows, ${assetParts.length} asset links`);

  // --- PM templates and schedules. ------------------------------------------------------------
  const templates = Array.from({ length: 120 }, (_, i) => {
    const steps = Array.from({ length: r.int(3, 5) }, (_, k) => ({
      label: `${r.pick(PM_STEPS)} (${k + 1})`,
      is_required: k < 2,
    }));
    return {
      id: newId(),
      name: `${r.pick(PM_TITLES)} – plan ${String(i + 1).padStart(3, '0')}`,
      description: 'Invented PM plan for the load test.',
      steps,
      minutes: r.pick([30, 45, 60, 90, 120]),
    };
  });
  await insertRows(
    db,
    'pm_templates',
    templates.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      checklist: JSON.stringify(t.steps),
      estimated_minutes: t.minutes,
      archived_at: null,
      ...base,
    })),
  );

  type Occurrence = {
    schedule: string;
    template: (typeof templates)[number];
    due: string;
    lead: number;
    last: boolean;
    assignee: string | null;
    priority: WoPriority;
  };
  type PlannedWo = { site: Site; asset: Asset; at: number; pm: Occurrence | null };
  const planned: PlannedWo[] = [];
  const scheduleRows: Row[] = [];
  const intervals: Array<[number, PmIntervalUnit, number]> = [
    [1, 'weeks', 10],
    [2, 'weeks', 10],
    [1, 'months', 40],
    [3, 'months', 25],
    [6, 'months', 10],
    [12, 'months', 5],
  ];
  const pmTaken = new Set<string>();
  let pmCount = 0;
  while (pmCount < WORKLOAD.preventive) {
    const site = r.pick(sites);
    const asset = r.pick(site.equipment);
    if (pmTaken.has(asset.id)) continue;
    pmTaken.add(asset.id);
    const [count, unit] = pickInterval(r, intervals);
    const lead = Math.min(r.int(0, 7), maxLeadDays(count, unit));
    const anchor = utcDay(start + r.next() * (now - start - 60 * DAY));
    const rule: PmRule = {
      recurrence: 'fixed',
      interval_count: count,
      interval_unit: unit,
      anchor_on: anchor,
      next_due_on: anchor,
      lead_days: lead,
    };
    const id = newId();
    const template = r.pick(templates);
    const assignee = r.chance(0.5) ? r.pick(site.technicians) : null;
    const priority = r.weighted({ high: 15, medium: 70, low: 15 } as Record<WoPriority, number>);
    const occurrences: string[] = [];
    for (let n = 0; ; n += 1) {
      const due = fixedOccurrence(rule, n);
      if (addDays(due, -lead) > site.today) break;
      occurrences.push(due);
    }
    const nextDue = fixedOccurrence(rule, occurrences.length);
    occurrences.forEach((due, i) => {
      const at = Math.min(dayStart(addDays(due, -lead)) + r.int(1, 60) * MINUTE, now - 5 * MINUTE);
      planned.push({
        site,
        asset,
        at,
        pm: {
          schedule: id,
          template,
          due,
          lead,
          last: i === occurrences.length - 1,
          assignee,
          priority,
        },
      });
    });
    pmCount += occurrences.length;
    scheduleRows.push({
      id,
      site_id: site.id,
      asset_id: asset.id,
      template_id: template.id,
      trigger_type: 'calendar',
      recurrence: 'fixed',
      interval_count: count,
      interval_unit: unit,
      anchor_on: anchor,
      next_due_on: nextDue,
      lead_days: lead,
      priority,
      assignee_id: assignee,
      archived_at: null,
      created_at: new Date(dayStart(anchor) - 7 * DAY),
      updated_at: new Date(dayStart(anchor) - 7 * DAY),
    });
    auditRow(
      buffer,
      dayStart(anchor) - 7 * DAY,
      { type: 'user', id: site.managers[0] ?? admin },
      'pm_schedule.create',
      { type: 'pm_schedule', id, site_id: site.id },
      {
        asset_id: asset.id,
        template_id: template.id,
        interval_count: count,
        interval_unit: unit,
        anchor_on: anchor,
        lead_days: lead,
      },
    );
  }
  await insertRows(db, 'pm_schedules', scheduleRows);
  await buffer.flush(db, ['audit_events']);
  step(`${templates.length} PM templates, ${scheduleRows.length} schedules`);

  // --- Corrective work: the rest of the 200,000, spread over the 5 years. ---------------------
  const corrective = WORKLOAD.workOrders - planned.length;
  for (let i = 0; i < corrective; i += 1) {
    const site = r.pick(sites);
    planned.push({
      site,
      asset: r.pick(site.workAssets),
      at: start + r.next() * (now - start - 10 * MINUTE),
      pm: null,
    });
  }
  planned.sort((a, b) => a.at - b.at);

  const failure = {
    problem: lookups.failure_problem.map((l) => l.id),
    cause: lookups.failure_cause.map((l) => l.id),
    remedy: lookups.failure_remedy.map((l) => l.id),
  };
  const laborCategories = lookups.labor_category.map((l) => l.id);
  const counts = { wo: 0, events: 0, requests: 0, movements: 0, notifications: 0 };
  const order: Table[] = [
    'work_requests',
    'work_orders',
    'wo_checklist_items',
    'wo_events',
    'stock_movements',
    'notifications',
    'audit_events',
  ];
  let requestNumber = 0;

  for (let index = 0; index < planned.length; index += 1) {
    const p = planned[index] as PlannedWo;
    const number = index + 1;
    const { site } = p;
    const id = newId();
    const createdAt = Math.round(p.at);
    const clamp = (prev: number, delta: number) =>
      Math.min(prev + delta, Math.max(prev + 1_000, now - MINUTE));
    const ageDays = (now - createdAt) / DAY;
    const status = p.pm ? pmStatus(r, p.pm, site.today) : correctiveStatus(r, ageDays);
    const kind = p.pm ? 'preventive' : 'corrective';
    const priority: WoPriority = p.pm
      ? p.pm.priority
      : r.weighted({ critical: 3, high: 15, medium: 60, low: 22 });
    const title = p.pm ? p.pm.template.name : `${r.pick(PROBLEMS)} at ${p.asset.name}`;
    const description = p.pm
      ? p.pm.template.description
      : `Reported problem: ${title.toLowerCase()}. Invented for the load test.`;
    const technician = p.pm?.assignee ?? r.pick(site.technicians);
    const assignee = status === 'open' && !p.pm?.assignee && r.chance(0.4) ? null : technician;
    const manager = r.pick(site.managers);

    // Converted requests: 30 % of corrective work.
    let requestId: string | null = null;
    let createdBy: string | null = null;
    if (!p.pm) {
      createdBy = r.chance(0.5) ? manager : technician;
      if (r.chance(0.3)) {
        requestId = newId();
        requestNumber += 1;
        const portal = r.chance(0.3);
        const requestedAt = createdAt - r.int(10, 48 * 60) * MINUTE;
        createdBy = manager;
        const requester = r.pick(site.requesters);
        buffer.add(
          'work_requests',
          requestRow(
            requestId,
            requestNumber,
            site.id,
            p.asset,
            portal ? null : requester,
            requestedAt,
            'converted',
            manager,
            createdAt,
            null,
            title,
          ),
        );
        auditRow(
          buffer,
          requestedAt,
          portal ? { type: 'system' } : { type: 'user', id: requester },
          portal ? 'requests.submit' : 'work_request.create',
          { type: 'work_request', id: requestId, site_id: site.id },
          { number: requestNumber, asset_id: p.asset.id, category_id: p.asset.category_id },
        );
        auditRow(
          buffer,
          createdAt,
          { type: 'user', id: manager },
          'work_request.convert',
          { type: 'work_request', id: requestId, site_id: site.id },
          { work_order_id: id },
        );
        counts.requests += 1;
      }
    }
    const dueOn = p.pm ? p.pm.due : r.chance(0.6) ? utcDay(createdAt + r.int(1, 14) * DAY) : null;
    const plannedOn = p.pm
      ? p.pm.due
      : dueOn && r.chance(0.7)
        ? utcDay(createdAt + r.int(0, 7) * DAY)
        : null;
    const estimated = p.pm
      ? p.pm.template.minutes
      : r.chance(0.6)
        ? r.pick([30, 60, 90, 120, 240])
        : null;

    // The timeline (B-02 transitions) up to the WO's status.
    const events: Row[] = [];
    let t = createdAt;
    let version = 1;
    let holdReason: WoHoldReason | null = null;
    const change = (
      from: WoStatus,
      to: WoStatus,
      user: string,
      delta: number,
      transition: string,
      extra: Row = {},
    ) => {
      t = clamp(t, delta);
      const reason = (extra.reason as string | undefined) ?? null;
      const hold = (extra.hold_reason as WoHoldReason | undefined) ?? null;
      events.push(
        eventRow(id, user, t, {
          event_type: 'status_change',
          from_status: from,
          to_status: to,
          hold_reason: hold,
          body: reason,
        }),
      );
      auditRow(
        buffer,
        t,
        { type: 'user', id: user },
        'work_order.transition',
        { type: 'work_order', id, site_id: site.id },
        { transition, from, to, hold_reason: hold, reason, ...(extra.failure as Row | undefined) },
      );
      version += 1;
    };
    const labor = (count: number) => {
      for (let k = 0; k < count; k += 1) {
        t = clamp(t, r.int(10, 240) * MINUTE);
        const minutes = r.int(1, 16) * 15;
        const category = r.chance(0.8) ? r.pick(laborCategories) : null;
        const eventId = newId();
        events.push(
          eventRow(
            id,
            technician,
            t,
            { event_type: 'labor', minutes, labor_category_id: category },
            eventId,
          ),
        );
        auditRow(
          buffer,
          t,
          { type: 'user', id: technician },
          'work_order.labor',
          { type: 'work_order', id, site_id: site.id },
          { event_id: eventId, minutes, labor_category_id: category },
        );
      }
    };
    const items = p.pm
      ? p.pm.template.steps.map((s, k) => ({
          id: newId(),
          label: s.label,
          is_required: s.is_required,
          sort_order: k + 1,
        }))
      : [];
    let failures: Row | null = null;
    const started = status !== 'open' && !(status === 'cancelled' && r.chance(0.7));
    if (started) change('open', 'in_progress', technician, r.int(12, 48 * 60) * MINUTE, 'start');
    if (status === 'on_hold') {
      holdReason = r.pick(['parts', 'access', 'other'] as const);
      change('in_progress', 'on_hold', technician, r.int(30, 480) * MINUTE, 'hold', {
        hold_reason: holdReason,
      });
    }
    if (status === 'in_progress' && r.chance(0.5)) labor(1);
    if (status === 'completed' || status === 'verified') {
      if (r.chance(0.1)) {
        change('in_progress', 'on_hold', technician, r.int(30, 480) * MINUTE, 'hold', {
          hold_reason: 'parts',
        });
        change('on_hold', 'in_progress', technician, r.int(60, 72 * 60) * MINUTE, 'resume');
      }
      labor(r.int(1, 2));
      for (const item of items) {
        t = clamp(t, r.int(1, 20) * MINUTE);
        const result: ChecklistResult = r.weighted({ ok: 85, not_ok: 5, n_a: 5, value: 5 });
        const value = result === 'value' ? r.int(10, 900) / 10 : null;
        events.push(
          eventRow(id, technician, t, {
            event_type: 'checklist_result',
            checklist_item_id: item.id,
            result,
            value,
          }),
        );
        auditRow(
          buffer,
          t,
          { type: 'user', id: technician },
          'work_order.checklist_result',
          { type: 'work_order', id, site_id: site.id },
          { item_id: item.id, result, value },
        );
      }
      if (!p.pm) {
        failures = {
          failure_problem_id: r.pick(failure.problem),
          failure_cause_id: r.pick(failure.cause),
          failure_remedy_id: r.pick(failure.remedy),
        };
        // Parts used on a quarter of the corrective work.
        if (r.chance(0.25)) {
          const options = p.asset.parts.length > 0 ? p.asset.parts : site.stockedParts;
          for (let k = r.int(1, 2); k > 0; k -= 1) {
            const part = r.pick(options);
            const s = stock.get(`${part}/${site.id}`);
            if (!s) continue;
            t = clamp(t, r.int(1, 30) * MINUTE);
            const quantity = -r.int(1, 4);
            const movementId = newId();
            s.delta += quantity;
            s.last = Math.max(s.last, t);
            buffer.add(
              'stock_movements',
              movementRow(movementId, part, site.id, 'consume', quantity, id, technician, t),
            );
            auditRow(
              buffer,
              t,
              { type: 'user', id: technician },
              'stock.consume',
              { type: 'stock_movement', id: movementId, site_id: site.id },
              { part_id: part, part_code: partCodes.get(part), quantity, wo_id: id },
            );
            counts.movements += 1;
          }
        }
      }
      change('in_progress', 'completed', technician, r.int(10, 240) * MINUTE, 'complete', {
        failure: failures ?? {},
      });
    }
    if (status === 'verified')
      change('completed', 'verified', manager, r.int(2 * 60, 7 * 24 * 60) * MINUTE, 'verify');
    if (status === 'cancelled') {
      change(
        started ? 'in_progress' : 'open',
        'cancelled',
        manager,
        r.int(60, 10 * 24 * 60) * MINUTE,
        'cancel',
        { reason: r.pick(CANCEL_REASONS) },
      );
    }
    if (r.chance(0.25)) {
      const at = createdAt + r.next() * (t - createdAt);
      const eventId = newId();
      events.push(
        eventRow(id, technician, at, { event_type: 'note', body: r.pick(NOTES) }, eventId),
      );
      auditRow(
        buffer,
        at,
        { type: 'user', id: technician },
        'work_order.note',
        { type: 'work_order', id, site_id: site.id },
        { event_id: eventId },
      );
    }

    buffer.add('work_orders', {
      id,
      number,
      site_id: site.id,
      asset_id: p.asset.id,
      category_id: p.asset.category_id,
      request_id: requestId,
      kind,
      title,
      description,
      priority,
      status,
      hold_reason: status === 'on_hold' ? holdReason : null,
      assignee_id: assignee,
      planned_start_on: plannedOn,
      due_on: dueOn,
      estimated_minutes: estimated,
      created_by: createdBy,
      failure_problem_id: failures?.failure_problem_id ?? null,
      failure_cause_id: failures?.failure_cause_id ?? null,
      failure_remedy_id: failures?.failure_remedy_id ?? null,
      pm_schedule_id: p.pm?.schedule ?? null,
      pm_template_id: p.pm?.template.id ?? null,
      due_key: p.pm?.due ?? null,
      version,
      created_at: new Date(createdAt),
      updated_at: new Date(t),
    });
    auditRow(
      buffer,
      createdAt,
      createdBy ? { type: 'user', id: createdBy } : { type: 'system' },
      'work_order.create',
      { type: 'work_order', id, site_id: site.id },
      {
        number,
        kind,
        title,
        asset_id: p.asset.id,
        category_id: p.asset.category_id,
        request_id: requestId,
        priority,
        assignee_id: assignee,
        planned_start_on: plannedOn,
        due_on: dueOn,
        estimated_minutes: estimated,
        ...(p.pm
          ? { pm_schedule_id: p.pm.schedule, pm_template_id: p.pm.template.id, due_key: p.pm.due }
          : {}),
      },
    );
    for (const item of items) {
      buffer.add('wo_checklist_items', {
        id: item.id,
        wo_id: id,
        sort_order: item.sort_order,
        label: item.label,
        is_required: item.is_required,
        created_at: new Date(createdAt),
        updated_at: new Date(createdAt),
      });
    }
    for (const event of events) buffer.add('wo_events', event);
    counts.events += events.length;
    // The assignee's notification, for work of the last 180 days (B-70).
    if (assignee && ageDays < 180 && createdBy !== assignee) {
      buffer.add('notifications', {
        id: newId(),
        user_id: assignee,
        site_id: site.id,
        kind: 'wo_assigned',
        entity_type: 'work_order',
        entity_id: id,
        params: JSON.stringify({ number: woNumber(number), title }),
        created_at: new Date(createdAt),
        read_at:
          ageDays > 3 || r.chance(0.5)
            ? new Date(Math.min(createdAt + r.int(5, 600) * MINUTE, now))
            : null,
        pushed_at: new Date(createdAt),
      });
      counts.notifications += 1;
    }
    counts.wo += 1;
    if (counts.wo % 5_000 === 0 || index === planned.length - 1) {
      await buffer.flush(db, order);
      if (counts.wo % 50_000 === 0) step(`${counts.wo} work orders`);
    }
  }
  await sql`select setval('work_order_number_seq', ${planned.length})`.execute(db);
  step(
    `${counts.wo} work orders, ${counts.events} timeline events, ${counts.requests} converted requests, ${counts.movements} part uses`,
  );

  // Requests still new or rejected.
  for (let i = 0; i < 6_150; i += 1) {
    const site = r.pick(sites);
    const isNew = i < 150;
    const at = isNew ? now - r.next() * 14 * DAY : start + r.next() * (now - start - 15 * DAY);
    const id = newId();
    requestNumber += 1;
    const portal = r.chance(0.3);
    const requester = r.pick(site.requesters);
    const manager = r.pick(site.managers);
    const asset = r.pick(site.workAssets);
    const decidedAt = isNew ? null : Math.min(at + r.int(1, 72) * HOUR, now - MINUTE);
    buffer.add(
      'work_requests',
      requestRow(
        id,
        requestNumber,
        site.id,
        asset,
        portal ? null : requester,
        at,
        isNew ? 'new' : 'rejected',
        isNew ? null : manager,
        decidedAt,
        isNew ? null : 'Duplicate of an existing request.',
        `${r.pick(PROBLEMS)} at ${asset.name}`,
      ),
    );
    auditRow(
      buffer,
      at,
      portal ? { type: 'system' } : { type: 'user', id: requester },
      portal ? 'requests.submit' : 'work_request.create',
      { type: 'work_request', id, site_id: site.id },
      { number: requestNumber, asset_id: asset.id },
    );
    if (decidedAt)
      auditRow(
        buffer,
        decidedAt,
        { type: 'user', id: manager },
        'work_request.reject',
        { type: 'work_request', id, site_id: site.id },
        { reason: 'Duplicate of an existing request.' },
      );
  }
  await buffer.flush(db, ['work_requests', 'audit_events']);
  await sql`select setval('work_request_number_seq', ${requestNumber})`.execute(db);

  // Receipts: each stock row ends on a target level; on_hand = sum of its ledger (B-15).
  const stockUpdates: Row[] = [];
  for (const s of stock.values()) {
    const target = s.reorder !== null ? r.int(0, s.reorder * 3) : r.int(0, 20);
    let toReceive = target - s.delta;
    const receipts = toReceive > 0 ? Math.min(r.int(1, 4), toReceive) : 0;
    for (let k = receipts; k > 0; k -= 1) {
      const quantity = k === 1 ? toReceive : r.int(1, toReceive - (k - 1));
      toReceive -= quantity;
      const at = start + r.next() * (now - start - DAY);
      const id = newId();
      s.last = Math.max(s.last, at);
      buffer.add(
        'stock_movements',
        movementRow(id, s.part_id, s.site_id, 'receive', quantity, null, admin, at),
      );
      auditRow(
        buffer,
        at,
        { type: 'user', id: admin },
        'stock.receive',
        { type: 'stock_movement', id, site_id: s.site_id },
        { part_id: s.part_id, part_code: partCodes.get(s.part_id), quantity },
      );
    }
    const lowSince = isLowStock(target, s.reorder) ? new Date(s.last) : null;
    stockUpdates.push({ id: s.id, on_hand: target, low_since: lowSince });
  }
  await buffer.flush(db, ['stock_movements', 'audit_events']);
  for (let i = 0; i < stockUpdates.length; i += 1_000) {
    const chunk = stockUpdates.slice(i, i + 1_000);
    await sql`
      update part_stock as s
      set on_hand = v.on_hand::numeric, low_since = v.low_since::timestamptz,
          notified_low_since = v.low_since::timestamptz
      from (values ${sql.join(chunk.map((u) => sql`(${u.id}::uuid, ${u.on_hand}, ${u.low_since})`))})
        as v(id, on_hand, low_since)
      where s.id = v.id`.execute(db);
  }
  step('requests and stock receipts');

  // --- Sensors, 90 days of readings, rollups, rules and alerts. ------------------------------
  const sensorRows: Row[] = [];
  const sensorBases: { id: string; base: number }[] = [];
  const sensorSites = new Map<string, string>();
  const perSiteSensors = WORKLOAD.sensors / WORKLOAD.sites;
  for (const site of sites) {
    const used = new Set<string>();
    let made = 0;
    while (made < perSiteSensors) {
      const asset = r.pick(site.equipment);
      if (used.has(asset.id)) continue;
      used.add(asset.id);
      for (const [key, unit] of SENSOR_KEYS) {
        if (made >= perSiteSensors) break;
        const id = newId();
        sensorRows.push({
          id,
          site_id: site.id,
          asset_id: asset.id,
          sensor_key: key,
          unit,
          kind: 'gauge',
          archived_at: null,
          ...base,
        });
        sensorBases.push({ id, base: r.int(10, 99) });
        sensorSites.set(id, site.id);
        made += 1;
      }
    }
  }
  await insertRows(db, 'sensors', sensorRows);
  const readingsTo = Math.floor(now / MINUTE) * MINUTE - MINUTE;
  const readingsFrom = readingsTo - WORKLOAD.readingDays * DAY + MINUTE;
  const values = sql.join(sensorBases.map((s) => sql`(${s.id}::uuid, ${s.base}::float8)`));
  // In time order, one day per statement, as readings arrive (the BRIN index on `at` relies on it).
  for (let from = readingsFrom; from <= readingsTo; from += DAY) {
    const to = Math.min(from + DAY - MINUTE, readingsTo);
    await sql`
      insert into readings (sensor_id, at, value)
      select s.id, t, round((s.base * (1 + 0.1 * sin(2 * pi() * extract(epoch from t) / 86400))
               + (random() - 0.5) * s.base * 0.02)::numeric, 2)::float8
      from (values ${values}) as s(id, base),
           generate_series(${new Date(from)}::timestamptz, ${new Date(to)}::timestamptz, interval '1 minute') as t
      order by t, s.id`.execute(db);
  }
  await sql`
    update sensors as s
    set last_at = l.at, last_value = l.value, rollup_from = ${new Date(readingsFrom)}
    from sensors as s2
    cross join lateral (select at, value from readings where sensor_id = s2.id
                        order by at desc limit 1) as l
    where s2.id = s.id`.execute(db);
  step(`${sensorRows.length} sensors, ${WORKLOAD.readingDays} days of readings`);
  const quiet = () => undefined;
  await runRollup({
    db,
    now: options.now,
    log: {
      debug: quiet,
      info: quiet,
      warn: quiet,
      error: (obj, msg) => log(`${msg} ${JSON.stringify(obj)}`),
    },
  });
  step('rollups');

  const ruleRows: Row[] = [];
  const alertRows: Row[] = [];
  for (const s of sensorBases.filter(() => r.chance(0.5))) {
    const site = sensorSites.get(s.id) ?? '';
    const id = newId();
    const threshold = Math.round(s.base * 1.5);
    const action = r.chance(0.2) ? 'alert_wo' : 'alert';
    ruleRows.push({
      id,
      site_id: site,
      sensor_id: s.id,
      name: `High value on sensor ${ruleRows.length + 1}`,
      operator: '>',
      threshold,
      duration_s: 300,
      hysteresis: 0,
      action,
      wo_priority: action === 'alert_wo' ? 'high' : null,
      is_active: true,
      state: 'normal',
      evaluated_at: new Date(readingsTo),
      archived_at: null,
      ...base,
    });
    const siteInfo = sites.find((x) => x.id === site);
    for (let k = r.int(0, 20); k > 0; k -= 1) {
      const fired = readingsFrom + r.next() * (readingsTo - readingsFrom - 3 * HOUR);
      const acknowledged = r.chance(0.9);
      alertRows.push({
        id: newId(),
        site_id: site,
        rule_id: id,
        fired_at: new Date(fired),
        value: threshold * 1.05,
        cleared_at: new Date(fired + r.int(10, 120) * MINUTE),
        acknowledged_at: acknowledged ? new Date(fired + r.int(5, 60) * MINUTE) : null,
        acknowledged_by: acknowledged ? r.pick(siteInfo?.managers ?? [admin]) : null,
        wo_id: null,
        created_at: new Date(fired),
        updated_at: new Date(fired),
      });
    }
  }
  await insertRows(db, 'rules', ruleRows);
  await insertRows(db, 'alerts', alertRows);
  step(`${ruleRows.length} rules, ${alertRows.length} alerts`);
}

// --- Helpers -------------------------------------------------------------------------------

function customValues(r: Random, fields: readonly FieldDef[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    if (!field.required && r.chance(0.3)) continue;
    if (field.type === 'text') values[field.key] = `SN${r.int(100_000, 999_999)}`;
    else if (field.type === 'number') values[field.key] = r.int(1, 500);
    else if (field.type === 'date')
      values[field.key] = `20${r.int(10, 24)}-0${r.int(1, 9)}-1${r.int(0, 9)}`;
    else values[field.key] = r.pick(field.options ?? ['']);
  }
  return customFieldsSchema(fields).parse(values);
}

function pickInterval(
  r: Random,
  intervals: ReadonlyArray<[number, PmIntervalUnit, number]>,
): [number, PmIntervalUnit] {
  const total = intervals.reduce((sum, [, , w]) => sum + w, 0);
  let x = r.next() * total;
  for (const [count, unit, w] of intervals) {
    x -= w;
    if (x < 0) return [count, unit];
  }
  return [1, 'months'];
}

function correctiveStatus(r: Random, ageDays: number): WoStatus {
  if (ageDays > 60) {
    return r.weighted({
      open: 0.4,
      on_hold: 0.3,
      in_progress: 0.3,
      completed: 4,
      cancelled: 7,
      verified: 88,
    });
  }
  if (ageDays > 14) {
    return r.weighted({
      open: 15,
      in_progress: 10,
      on_hold: 6,
      completed: 25,
      cancelled: 4,
      verified: 40,
    });
  }
  return r.weighted({
    open: 45,
    in_progress: 20,
    on_hold: 5,
    completed: 15,
    cancelled: 2,
    verified: 13,
  });
}

/** Only a schedule's latest occurrence may be open (one open WO per schedule, B-57). */
function pmStatus(r: Random, o: { due: string; last: boolean }, today: string): WoStatus {
  if (!o.last) {
    const recent = o.due >= addDays(today, -30);
    return r.weighted({ verified: recent ? 70 : 93, completed: recent ? 25 : 2, cancelled: 5 });
  }
  if (o.due >= addDays(today, -3)) return r.weighted({ open: 70, in_progress: 30 });
  return r.weighted({ verified: 60, completed: 10, open: 20, in_progress: 7, on_hold: 3 });
}

function eventRow(woId: string, userId: string, at: number, fields: Row, id = newId()): Row {
  return {
    id,
    wo_id: woId,
    user_id: userId,
    event_type: fields.event_type,
    from_status: fields.from_status ?? null,
    to_status: fields.to_status ?? null,
    hold_reason: fields.hold_reason ?? null,
    body: fields.body ?? null,
    minutes: fields.minutes ?? null,
    labor_category_id: fields.labor_category_id ?? null,
    checklist_item_id: fields.checklist_item_id ?? null,
    result: fields.result ?? null,
    value: fields.value ?? null,
    occurred_at: new Date(at),
    created_at: new Date(at),
  };
}

function requestRow(
  id: string,
  number: number,
  siteId: string,
  asset: Asset,
  requester: string | null,
  at: number,
  status: 'new' | 'converted' | 'rejected',
  decidedBy: string | null,
  decidedAt: number | null,
  rejectReason: string | null,
  description: string,
): Row {
  return {
    id,
    number,
    site_id: siteId,
    asset_id: asset.id,
    category_id: asset.category_id,
    description,
    source: requester ? 'app' : 'portal',
    requested_by: requester,
    reporter_name: requester ? null : `Visitor ${number}`,
    reporter_contact: null,
    status_token_hash: requester ? null : createHash('sha256').update(`load-${id}`).digest('hex'),
    status,
    decided_by: decidedBy,
    decided_at: decidedAt === null ? null : new Date(decidedAt),
    reject_reason: rejectReason,
    created_at: new Date(at),
    updated_at: new Date(decidedAt ?? at),
  };
}

function movementRow(
  id: string,
  partId: string,
  siteId: string,
  type: 'receive' | 'consume',
  quantity: number,
  woId: string | null,
  userId: string,
  at: number,
): Row {
  return {
    id,
    part_id: partId,
    site_id: siteId,
    movement_type: type,
    quantity,
    reason: null,
    wo_id: woId,
    user_id: userId,
    occurred_at: new Date(at),
    created_at: new Date(at),
  };
}

const COMPONENT_NAMES = [
  'Bearing',
  'Seal',
  'Coupling',
  'Belt',
  'Filter',
  'Valve',
  'Sensor',
  'Gearbox',
  'Fan',
  'Contactor',
];
const PART_NAMES = [
  'Ball bearing',
  'Shaft seal',
  'V-belt',
  'Air filter',
  'Oil filter',
  'Fuse',
  'Gasket set',
  'Relay',
  'Hose',
  'Grease cartridge',
];
const PM_TITLES = [
  'Lubrication round',
  'Safety inspection',
  'Filter change',
  'Belt check',
  'Thermal scan',
  'Vibration check',
  'Cleaning',
  'Calibration',
];
const PM_STEPS = [
  'Isolate and lock out',
  'Inspect visually',
  'Check for leaks',
  'Lubricate',
  'Measure temperature',
  'Tighten fixings',
  'Clean surfaces',
  'Test run',
];
const PROBLEMS = [
  'Leak',
  'Abnormal noise',
  'Vibration',
  'Overheating',
  'Does not start',
  'Trips repeatedly',
  'Loose guard',
  'Low pressure',
];
const NOTES = [
  'Done as planned.',
  'Waiting for parts.',
  'Needs follow-up work.',
  'No access to the asset.',
  'Cleaned and inspected.',
];
const CANCEL_REASONS = ['Duplicate work order.', 'No longer needed.', 'Asset replaced.'];
const SENSOR_KEYS: Array<[string, string]> = [
  ['pressure', 'bar'],
  ['temperature', '°C'],
  ['vibration', 'mm/s'],
];
