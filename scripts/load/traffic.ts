// The traffic of the load test (DECISIONS B-104 points 2–6): virtual users who open pages the way
// the SPA does (each page's API calls in parallel, then a think time), and site gateways that
// send readings over REST and the embedded MQTT broker.

import mqtt, { type MqttClient } from 'mqtt';
import { newId } from '../../src/shared/ids.ts';
import type { Random } from './random.ts';
import { record, type Stats, type Target } from './stats.ts';

// --- Facts read from the load database before the run ---------------------------------------

export type SiteFacts = {
  id: string;
  code: string;
  /** A sample of the site's work orders, all statuses. */
  wos: string[];
  /** Equipment with sensors first, then other assets. */
  assets: string[];
  sensors: string[];
  searchTerms: string[];
  /** Active work categories (requests need one, B-30). */
  categories: string[];
};

export type LoadUser = {
  email: string;
  role: 'admin' | 'manager' | 'technician' | 'requester';
  /** Null for Admins (all sites). */
  site: SiteFacts | null;
};

// --- A signed-in user ---------------------------------------------------------------------

type Client = {
  user: LoadUser;
  cookie: string;
  /** Work orders seen on the user's last lists: open the next detail from them. */
  seen: { id: string; status: string; version?: number }[];
};

export async function signIn(base: string, user: LoadUser): Promise<Client> {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ email: user.email, password: 'load-test-password' }),
  });
  if (res.status !== 200)
    throw new Error(`Sign-in of ${user.email}: ${res.status} ${await res.text()}`);
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { user, cookie, seen: [] };
}

type Call = { name: string; target: Target; method?: 'GET' | 'POST'; path: string; body?: unknown };

type Ctx = { base: string; stats: Stats; r: Random; sites: SiteFacts[]; today: string };

async function call(ctx: Ctx, client: Client, c: Call): Promise<unknown> {
  const started = performance.now();
  const startedAt = Date.now();
  let error: string | null = null;
  let data: unknown = null;
  try {
    const res = await fetch(`${ctx.base}/api/v1${c.path}`, {
      method: c.method ?? 'GET',
      headers: {
        cookie: client.cookie,
        origin: ctx.base,
        ...(c.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: c.body === undefined ? undefined : JSON.stringify(c.body),
    });
    const text = await res.text();
    if (res.status >= 400) error = String(res.status);
    else if ((res.headers.get('content-type') ?? '').includes('json')) data = JSON.parse(text);
  } catch (err) {
    error = err instanceof Error ? err.name : 'network';
  }
  record(ctx.stats, c.name, c.target, startedAt, performance.now() - started, error);
  return data;
}

/** A page: its calls in parallel, as the SPA sends them; the page time is the slowest. */
async function page(
  ctx: Ctx,
  client: Client,
  name: string | null,
  calls: Call[],
): Promise<unknown[]> {
  const started = performance.now();
  const startedAt = Date.now();
  const results = await Promise.all(calls.map((c) => call(ctx, client, c)));
  if (name) record(ctx.stats, name, 'page', startedAt, performance.now() - started, null);
  return results;
}

type Item = { id: string; status?: string; version?: number };

function remember(client: Client, data: unknown): void {
  const items = (data as { items?: Item[] } | null)?.items;
  if (!items || items.length === 0) return;
  client.seen = items
    .slice(0, 50)
    .map((i) => ({ id: i.id, status: i.status ?? '', version: i.version }));
}

const BELL: Call = {
  name: 'GET /notifications (bell)',
  target: 'list',
  path: '/notifications?unread=true&limit=1',
};

function siteOf(ctx: Ctx, client: Client): SiteFacts {
  return client.user.site ?? ctx.r.pick(ctx.sites);
}

function siteParam(client: Client): string {
  return client.user.site ? `site_id=${client.user.site.id}&` : '';
}

// --- Pages --------------------------------------------------------------------------------

type PageFn = (ctx: Ctx, client: Client) => Promise<void>;

const dashboard: PageFn = async (ctx, client) => {
  const q = client.user.site ? `?site_id=${client.user.site.id}` : '';
  const name =
    client.user.role === 'admin' ? 'PAGE dashboard (all sites)' : 'PAGE dashboard (one site)';
  await page(ctx, client, name, [
    {
      name:
        client.user.role === 'admin' ? 'GET /dashboard (all sites)' : 'GET /dashboard (one site)',
      target: 'page',
      path: `/dashboard${q}`,
    },
    BELL,
  ]);
};

const myWork: PageFn = async (ctx, client) => {
  const [list] = await page(ctx, client, null, [
    {
      name: 'GET /work-orders (my work)',
      target: 'list',
      path: '/work-orders?assignee_id=me&status=open,in_progress,on_hold&limit=50',
    },
    BELL,
  ]);
  remember(client, list);
};

const backlog: PageFn = async (ctx, client) => {
  const priority = ctx.r.chance(0.3)
    ? `priority=${ctx.r.pick(['critical', 'high', 'medium', 'low'])}&`
    : '';
  const [list] = await page(ctx, client, null, [
    {
      name: 'GET /work-orders (backlog)',
      target: 'list',
      path: `/work-orders?${siteParam(client)}${priority}status=open,in_progress,on_hold&limit=50`,
    },
    BELL,
  ]);
  remember(client, list);
};

const woSearch: PageFn = async (ctx, client) => {
  const term = ctx.r.pick(siteOf(ctx, client).searchTerms);
  const [list] = await page(ctx, client, null, [
    {
      name: 'GET /work-orders (search)',
      target: 'list',
      path: `/work-orders?${siteParam(client)}q=${encodeURIComponent(term)}&limit=50`,
    },
  ]);
  remember(client, list);
};

const woHistory: PageFn = async (ctx, client) => {
  const offset = ctx.r.pick([0, 0, 50, 500, 5000]);
  await page(ctx, client, null, [
    {
      name: 'GET /work-orders (closed, by number, paged)',
      target: 'list',
      path: `/work-orders?${siteParam(client)}status=verified,cancelled&sort=-number&limit=50&offset=${offset}`,
    },
  ]);
};

const calendar: PageFn = async (ctx, client) => {
  const site = siteOf(ctx, client);
  const monday = mondayOf(ctx.today, ctx.r.int(-2, 2));
  await page(ctx, client, null, [
    {
      name: 'GET /work-orders (week calendar)',
      target: 'list',
      path: `/work-orders?site_id=${site.id}&planned_from=${monday}&planned_to=${addDays(monday, 6)}&limit=500`,
    },
  ]);
};

const woDetail: PageFn = async (ctx, client) => {
  const id =
    client.seen.length > 0 && ctx.r.chance(0.7)
      ? ctx.r.pick(client.seen).id
      : ctx.r.pick(siteOf(ctx, client).wos);
  await page(ctx, client, null, [
    { name: 'GET /work-orders/:id', target: 'list', path: `/work-orders/${id}` },
    { name: 'GET /work-orders/:id/events', target: 'list', path: `/work-orders/${id}/events` },
    {
      name: 'GET /work-orders/:id/checklist',
      target: 'list',
      path: `/work-orders/${id}/checklist`,
    },
    { name: 'GET /work-orders/:id/parts', target: 'list', path: `/work-orders/${id}/parts` },
    { name: 'GET /work-orders/:id/alerts', target: 'list', path: `/work-orders/${id}/alerts` },
  ]);
};

const assetList: PageFn = async (ctx, client) => {
  const search = ctx.r.chance(0.5);
  const term = ctx.r.pick(siteOf(ctx, client).searchTerms);
  await page(ctx, client, null, [
    search
      ? {
          name: 'GET /assets (search)',
          target: 'list',
          path: `/assets?${siteParam(client)}q=${encodeURIComponent(term)}&limit=50`,
        }
      : {
          name: 'GET /assets (list)',
          target: 'list',
          path: `/assets?${siteParam(client)}limit=50&offset=${ctx.r.pick([0, 50, 1000])}`,
        },
  ]);
};

const assetDetail: PageFn = async (ctx, client) => {
  const id = ctx.r.pick(siteOf(ctx, client).assets);
  await page(ctx, client, null, [
    { name: 'GET /assets/:id', target: 'list', path: `/assets/${id}` },
    { name: 'GET /assets/:id/history', target: 'list', path: `/assets/${id}/history?limit=50` },
    { name: 'GET /assets/:id/sensors', target: 'list', path: `/assets/${id}/sensors` },
    { name: 'GET /assets/:id/parts', target: 'list', path: `/assets/${id}/parts` },
    { name: 'GET /assets/:id/rules', target: 'list', path: `/assets/${id}/rules` },
  ]);
};

const sensorChart: PageFn = async (ctx, client) => {
  const id = ctx.r.pick(siteOf(ctx, client).sensors);
  const range = ctx.r.pick(['24h', '7d', '90d']);
  await page(ctx, client, null, [
    {
      name: `GET /sensors/:id/readings (${range})`,
      target: 'list',
      path: `/sensors/${id}/readings?range=${range}`,
    },
  ]);
};

const syncPull: PageFn = async (ctx, client) => {
  await page(ctx, client, null, [{ name: 'GET /sync/pull', target: 'list', path: '/sync/pull' }]);
};

const notifications: PageFn = async (ctx, client) => {
  await page(ctx, client, null, [
    { name: 'GET /notifications (list)', target: 'list', path: '/notifications?limit=50' },
  ]);
};

const requests: PageFn = async (ctx, client) => {
  const status = client.user.role === 'requester' ? '' : 'status=new&';
  await page(ctx, client, null, [
    {
      name: 'GET /work-requests',
      target: 'list',
      path: `/work-requests?${siteParam(client)}${status}limit=50`,
    },
  ]);
};

const parts: PageFn = async (ctx, client) => {
  const which = ctx.r.int(0, 2);
  const calls: Call[] = [
    {
      name: 'GET /parts (search)',
      target: 'list',
      path: `/parts?q=${ctx.r.pick(['bearing', 'filter', 'P-01', 'seal'])}&limit=100`,
    },
    {
      name: 'GET /parts/stock',
      target: 'list',
      path: `/parts/stock?${siteParam(client)}limit=100`,
    },
    {
      name: 'GET /parts/low-stock',
      target: 'list',
      path: `/parts/low-stock${client.user.site ? `?site_id=${client.user.site.id}` : ''}`,
    },
  ];
  await page(ctx, client, null, [calls[which] as Call]);
};

const pm: PageFn = async (ctx, client) => {
  await page(ctx, client, null, [
    ctx.r.chance(0.5)
      ? {
          name: 'GET /pm-schedules',
          target: 'list',
          path: `/pm-schedules?${siteParam(client)}limit=100`,
        }
      : {
          name: 'GET /pm-forecast',
          target: 'list',
          path: `/pm-forecast?${siteParam(client)}days=30`,
        },
  ]);
};

const alerts: PageFn = async (ctx, client) => {
  const view = ctx.r.pick(['unacknowledged', 'all']);
  await page(ctx, client, null, [
    {
      name: `GET /alerts (${view})`,
      target: 'list',
      path: `/alerts?${siteParam(client)}view=${view}&limit=50`,
    },
  ]);
};

const reports: PageFn = async (ctx, client) => {
  const s = siteParam(client);
  const year = `from=${addDays(ctx.today, -365)}&to=${ctx.today}`;
  const quarter = `from=${addDays(ctx.today, -90)}&to=${ctx.today}`;
  const calls: Call[] = [
    { name: 'GET /reports/backlog', target: 'report', path: `/reports/backlog?${s}limit=50` },
    { name: 'GET /reports/mttr (90 days)', target: 'report', path: `/reports/mttr?${s}${quarter}` },
    {
      name: 'GET /reports/workload (90 days)',
      target: 'report',
      path: `/reports/workload?${s}${quarter}`,
    },
    {
      name: 'GET /reports/pm-compliance-trend (1 year)',
      target: 'report',
      path: `/reports/pm-compliance-trend?${s}${year}`,
    },
    {
      name: 'GET /pm-compliance (90 days)',
      target: 'report',
      path: `/pm-compliance?${s}${quarter}`,
    },
  ];
  await page(ctx, client, null, [ctx.r.pick(calls)]);
};

const auditLog: PageFn = async (ctx, client) => {
  const wo = ctx.r.pick(ctx.r.pick(ctx.sites).wos);
  await page(ctx, client, null, [
    ctx.r.chance(0.5)
      ? { name: 'GET /audit-events (latest)', target: 'list', path: '/audit-events?limit=50' }
      : {
          name: 'GET /audit-events (one record)',
          target: 'list',
          path: `/audit-events?entity_type=work_order&entity_id=${wo}&limit=50`,
        },
  ]);
};

const exports: PageFn = async (ctx, client) => {
  await page(ctx, client, null, [
    {
      name: 'GET /work-orders?format=csv (open backlog)',
      target: 'export',
      path: `/work-orders?${siteParam(client)}status=open,in_progress,on_hold&format=csv`,
    },
  ]);
};

// Writes (B-104 point 2: about 1 in 10 actions).

const techWrite: PageFn = async (ctx, client) => {
  const mine = client.seen.filter((w) => w.status === 'open' || w.status === 'in_progress');
  const wo = mine.length > 0 ? ctx.r.pick(mine) : null;
  if (!wo) return myWork(ctx, client);
  if (wo.status === 'open') {
    await call(ctx, client, {
      name: 'POST /work-orders/:id/transition (start)',
      target: 'write',
      method: 'POST',
      path: `/work-orders/${wo.id}/transition`,
      body: { op_id: newId(), transition: 'start' },
    });
    wo.status = 'in_progress';
  } else if (ctx.r.chance(0.5)) {
    await call(ctx, client, {
      name: 'POST /work-orders/:id/labor',
      target: 'write',
      method: 'POST',
      path: `/work-orders/${wo.id}/labor`,
      body: { op_id: newId(), minutes: ctx.r.pick([15, 30, 45, 60]) },
    });
  } else {
    await call(ctx, client, {
      name: 'POST /work-orders/:id/notes',
      target: 'write',
      method: 'POST',
      path: `/work-orders/${wo.id}/notes`,
      body: { op_id: newId(), body: 'Checked during the load test.' },
    });
  }
};

const managerWrite: PageFn = async (ctx, client) => {
  const site = siteOf(ctx, client);
  await call(ctx, client, {
    name: 'POST /work-orders',
    target: 'write',
    method: 'POST',
    path: '/work-orders',
    body: {
      op_id: newId(),
      site_id: site.id,
      asset_id: ctx.r.pick(site.assets),
      title: 'Load test: inspect the guard',
      priority: 'medium',
    },
  });
};

const requesterWrite: PageFn = async (ctx, client) => {
  const site = siteOf(ctx, client);
  await call(ctx, client, {
    name: 'POST /work-requests',
    target: 'write',
    method: 'POST',
    path: '/work-requests',
    body: {
      op_id: newId(),
      site_id: site.id,
      asset_id: ctx.r.pick(site.assets),
      category_id: ctx.r.pick(site.categories),
      description: 'Load test: the door does not close.',
    },
  });
};

const PAGES: Record<LoadUser['role'], Array<[PageFn, number]>> = {
  technician: [
    [myWork, 22],
    [woDetail, 25],
    [assetDetail, 10],
    [sensorChart, 5],
    [dashboard, 10],
    [syncPull, 8],
    [notifications, 5],
    [assetList, 5],
    [techWrite, 10],
  ],
  manager: [
    [dashboard, 15],
    [backlog, 14],
    [woSearch, 7],
    [woHistory, 5],
    [calendar, 5],
    [woDetail, 14],
    [assetList, 5],
    [assetDetail, 7],
    [requests, 5],
    [parts, 4],
    [pm, 4],
    [alerts, 3],
    [reports, 4],
    [exports, 1],
    [managerWrite, 7],
  ],
  admin: [
    [dashboard, 15],
    [backlog, 12],
    [woSearch, 7],
    [woHistory, 5],
    [woDetail, 12],
    [assetList, 6],
    [assetDetail, 6],
    [requests, 4],
    [parts, 4],
    [pm, 4],
    [alerts, 3],
    [reports, 6],
    [auditLog, 8],
    [exports, 1],
    [managerWrite, 7],
  ],
  requester: [
    [requests, 70],
    [requesterWrite, 30],
  ],
};

function choosePage(r: Random, role: LoadUser['role']): PageFn {
  const pages = PAGES[role];
  const total = pages.reduce((sum, [, w]) => sum + w, 0);
  let x = r.next() * total;
  for (const [fn, w] of pages) {
    x -= w;
    if (x < 0) return fn;
  }
  return pages[0]?.[0] ?? dashboard;
}

export type UserLoad = { thinkMs: [number, number] | null; until: number };

/** One virtual user: pages until `until`, with a think time between them (null: none). */
export async function runUser(ctx: Ctx, client: Client, load: UserLoad): Promise<void> {
  // Spread the users' first pages over the first think time.
  if (load.thinkMs) await sleep(ctx.r.int(0, load.thinkMs[1]));
  while (Date.now() < load.until) {
    await choosePage(ctx.r, client.user.role)(ctx, client);
    if (load.thinkMs) await sleep(ctx.r.int(load.thinkMs[0], load.thinkMs[1]));
  }
}

export type { Client, Ctx };

// --- Gateways: readings over REST and MQTT --------------------------------------------------

export type GatewaySensor = { id: string; asset: string; key: string; base: number };

export type Gateway = {
  site: string;
  key: string;
  prefix: string;
  sensors: GatewaySensor[];
  mqtt: MqttClient;
  /** Next sensor of the round robin. */
  cursor: number;
  carry: number;
};

export type IngestCounters = {
  sent: number;
  restAccepted: number;
  restRejected: number;
  restErrors: Record<string, number>;
  mqttSent: number;
  mqttErrors: number;
};

export function createIngestCounters(): IngestCounters {
  return { sent: 0, restAccepted: 0, restRejected: 0, restErrors: {}, mqttSent: 0, mqttErrors: 0 };
}

export async function connectGateway(
  mqttUrl: string,
  site: string,
  key: string,
  prefix: string,
  sensors: GatewaySensor[],
): Promise<Gateway> {
  const client = await mqtt.connectAsync(mqttUrl, {
    username: prefix,
    password: key,
    protocolVersion: 4,
    reconnectPeriod: 1000,
  });
  return { site, key, prefix, sensors, mqtt: client, cursor: 0, carry: 0 };
}

type ReadingSet = { asset: string; at: string; readings: Record<string, number> };

function value(sensor: GatewaySensor, at: number): number {
  const day = ((at % 86_400_000) / 86_400_000) * 2 * Math.PI;
  return Math.round(sensor.base * (1 + 0.1 * Math.sin(day)) * 100) / 100;
}

async function sendRest(
  ctx: Ctx,
  gw: Gateway,
  sets: ReadingSet[],
  name: string,
  counters: IngestCounters,
): Promise<void> {
  const started = performance.now();
  const startedAt = Date.now();
  let error: string | null = null;
  try {
    const res = await fetch(`${ctx.base}/api/v1/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${gw.key}` },
      body: JSON.stringify(sets),
    });
    const body = (await res.json()) as { accepted?: number; rejected?: unknown[] };
    if (res.status !== 200) error = String(res.status);
    counters.restAccepted += body.accepted ?? 0;
    counters.restRejected += body.rejected?.length ?? 0;
  } catch (err) {
    error = err instanceof Error ? err.name : 'network';
  }
  if (error) counters.restErrors[error] = (counters.restErrors[error] ?? 0) + 1;
  record(ctx.stats, name, 'ingest', startedAt, performance.now() - started, error);
}

async function sendMqtt(
  ctx: Ctx,
  gw: Gateway,
  set: ReadingSet,
  name: string,
  counters: IngestCounters,
): Promise<void> {
  const started = performance.now();
  const startedAt = Date.now();
  let error: string | null = null;
  try {
    // QoS 1: ManQI stores the message before its PUBACK (B-91).
    await gw.mqtt.publishAsync(
      `manqi/${set.asset}`,
      JSON.stringify({ at: set.at, readings: set.readings }),
      { qos: 1 },
    );
    counters.mqttSent += 1;
  } catch (err) {
    error = err instanceof Error ? err.name : 'mqtt';
    counters.mqttErrors += 1;
  }
  record(ctx.stats, name, 'ingest', startedAt, performance.now() - started, error);
}

/** The next `n` sensors of the round robin, grouped by asset (one reading set per asset). */
function nextSets(gw: Gateway, n: number, at: number): ReadingSet[] {
  const sets = new Map<string, ReadingSet>();
  const iso = new Date(at).toISOString();
  for (let i = 0; i < n; i += 1) {
    const sensor = gw.sensors[gw.cursor % gw.sensors.length] as GatewaySensor;
    gw.cursor += 1;
    let set = sets.get(sensor.asset);
    if (!set) {
      set = { asset: sensor.asset, at: iso, readings: {} };
      sets.set(sensor.asset, set);
    }
    if (set.readings[sensor.key] !== undefined) break; // one reading per sensor and instant
    set.readings[sensor.key] = value(sensor, at);
  }
  return [...sets.values()];
}

/**
 * Sustained ingestion at `perSecond` readings/s over all gateways until `until`: every second each
 * gateway sends its share, alternately per asset over REST (one request with all of them) and
 * MQTT (one asset-topic message each), B-104 point 5.
 */
export async function runIngest(
  ctx: Ctx,
  gateways: Gateway[],
  perSecond: number,
  until: number,
  counters: IngestCounters,
): Promise<void> {
  const share = perSecond / gateways.length;
  let tick = 0;
  const pending: Promise<void>[] = [];
  const startAt = Date.now();
  while (Date.now() < until) {
    const at = Date.now();
    for (const gw of gateways) {
      gw.carry += share;
      const n = Math.floor(gw.carry);
      gw.carry -= n;
      if (n === 0) continue;
      const sets = nextSets(gw, n, at);
      const rest = sets.filter((_, i) => (i + tick) % 2 === 0);
      const viaMqtt = sets.filter((_, i) => (i + tick) % 2 === 1);
      counters.sent += sets.reduce((sum, s) => sum + Object.keys(s.readings).length, 0);
      if (rest.length > 0)
        pending.push(sendRest(ctx, gw, rest, 'POST /ingest (sustained)', counters));
      for (const set of viaMqtt)
        pending.push(sendMqtt(ctx, gw, set, 'MQTT publish (sustained)', counters));
    }
    tick += 1;
    await sleep(Math.max(0, startAt + tick * 1000 - Date.now()));
  }
  await Promise.all(pending);
}

/** The sustained traffic uses up to 4 of a key's 10 messages/s (B-90); the burst takes 5, so neither is refused. */
const MQTT_BURST_PER_SECOND = 5;

export type BurstResult = {
  channel: 'rest' | 'mqtt';
  readings: number;
  ms: number;
  errors: number;
};

/**
 * One burst of 500 readings (B-104 point 6): a gateway flushing its backlog, so the readings are
 * of the last minute, a few per sensor. REST: one request of 500 to one gateway. MQTT: 500
 * readings as asset-topic messages from all gateways, no faster than the rate limit (10
 * messages/s per key, minus the sustained traffic).
 */
export async function burst(
  ctx: Ctx,
  gateways: Gateway[],
  channel: 'rest' | 'mqtt',
  counters: IngestCounters,
): Promise<BurstResult> {
  const now = Date.now();
  const started = performance.now();
  let errors = 0;
  if (channel === 'rest') {
    const gw = ctx.r.pick(gateways);
    const sets: ReadingSet[] = [];
    let count = 0;
    // Instants that the sustained traffic (whole milliseconds of "now") does not use.
    for (let k = 1; count < 500; k += 1) {
      const at = now - k * 5_000 - 37;
      for (const s of nextSets(gw, gw.sensors.length, at)) {
        const keys = Object.keys(s.readings).slice(0, 500 - count);
        const readings = Object.fromEntries(keys.map((key) => [key, s.readings[key] as number]));
        sets.push({ ...s, readings });
        count += keys.length;
        if (count >= 500) break;
      }
    }
    counters.sent += count;
    const before = Object.values(counters.restErrors).reduce((a, b) => a + b, 0);
    await sendRest(ctx, gw, sets, 'POST /ingest (burst of 500)', counters);
    errors = Object.values(counters.restErrors).reduce((a, b) => a + b, 0) - before;
    return { channel, readings: count, ms: performance.now() - started, errors };
  }
  // MQTT: per gateway 100 readings, a few messages a second within the key's rate limit.
  const mqttErrorsBefore = counters.mqttErrors;
  const perGateway = await Promise.all(
    gateways.map(async (gw) => {
      const sets: ReadingSet[] = [];
      let count = 0;
      for (let k = 1; count < 500 / gateways.length; k += 1) {
        for (const s of nextSets(gw, gw.sensors.length, now - k * 5_000 - 41)) {
          if (count >= 500 / gateways.length) break;
          sets.push(s);
          count += Object.keys(s.readings).length;
        }
      }
      for (let i = 0; i < sets.length; i += MQTT_BURST_PER_SECOND) {
        const second = performance.now();
        await Promise.all(
          sets
            .slice(i, i + MQTT_BURST_PER_SECOND)
            .map((s) => sendMqtt(ctx, gw, s, 'MQTT publish (burst)', counters)),
        );
        if (i + MQTT_BURST_PER_SECOND < sets.length) {
          await sleep(Math.max(0, 1000 - (performance.now() - second)));
        }
      }
      counters.sent += count;
      return { count };
    }),
  );
  errors = counters.mqttErrors - mqttErrorsBefore;
  return {
    channel,
    readings: perGateway.reduce((sum, g) => sum + g.count, 0),
    ms: performance.now() - started,
    errors,
  };
}

// --- Small helpers ------------------------------------------------------------------------

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function mondayOf(today: string, weeks: number): string {
  const d = new Date(`${today}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return addDays(today, -back + weeks * 7);
}
