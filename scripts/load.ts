// `npm run test:load` (M16, DECISIONS B-12, B-104; ARCHITECTURE §14): the reference workload
// against ManQI and PostgreSQL in Docker with the reference host's limits (compose.load.yaml).
//
//   1. Unless --keep: a new `manqi_load` database in the load container (PostgreSQL limits raised
//      while generating), migrated, filled with the invented reference data (load/generate.ts),
//      VACUUM ANALYZE.
//   2. PostgreSQL restarted with its limits (1 CPU / 3 GB, cold cache) and ManQI (1 CPU / 1 GB)
//      built and started on it.
//   3. Phases (B-104 point 2), each with a warm-up that is not measured:
//        reference   25 users with 3–8 s think time, readings at the reference rate (5/s)
//        ingest      the same users, 50 readings/s over REST and MQTT
//        burst       as ingest, plus a burst of 500 readings every minute (REST and MQTT in turn)
//        saturation  25 users without think time, readings at 5/s (headroom; not judged)
//   4. A Markdown table per phase (target, p50/p95/p99, pass/fail) and the raw numbers as JSON
//      in data/load/, plus the statements PostgreSQL logged as slower than 100 ms.
//
// Options: --phase reference|ingest|burst|saturation|all (default all), --duration <s> (600),
// --warmup <s> (120), --seed <n> (1), --keep (reuse the generated database), --leave-running
// (keep the containers for EXPLAIN on 127.0.0.1:55432).

import { execFile, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { sql } from 'kysely';
import { createDb, type Db } from '../src/server/db/connection.ts';
import { migrateToLatest } from '../src/server/db/migrate.ts';
import { generateLoadData, LOAD_SITES, loadApiKey, WORKLOAD } from './load/generate.ts';
import { createRandom } from './load/random.ts';
import { createStats, type SeriesSummary, type Stats, summarize } from './load/stats.ts';
import {
  type BurstResult,
  burst,
  type Client,
  type Ctx,
  connectGateway,
  createIngestCounters,
  type Gateway,
  type GatewaySensor,
  type IngestCounters,
  type LoadUser,
  runIngest,
  runUser,
  type SiteFacts,
  signIn,
  sleep,
} from './load/traffic.ts';

const run = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '..');
const COMPOSE = ['compose', '-f', path.join(ROOT, 'compose.load.yaml')];
const PG_URL = 'postgres://manqi:manqi-load-password@127.0.0.1:55432';
const BASE = 'http://127.0.0.1:3400';
const MQTT_URL = 'mqtt://127.0.0.1:18830';

const PHASES = ['reference', 'ingest', 'burst', 'saturation'] as const;
type Phase = (typeof PHASES)[number];

/** B-104 point 2: what each phase sends. */
const PHASE_LOAD: Record<
  Phase,
  { thinkMs: [number, number] | null; readingsPerSecond: number; bursts: boolean; judged: boolean }
> = {
  reference: { thinkMs: [3_000, 8_000], readingsPerSecond: 5, bursts: false, judged: true },
  ingest: { thinkMs: [3_000, 8_000], readingsPerSecond: 50, bursts: false, judged: true },
  burst: { thinkMs: [3_000, 8_000], readingsPerSecond: 50, bursts: true, judged: true },
  saturation: { thinkMs: null, readingsPerSecond: 5, bursts: false, judged: false },
};

function log(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function docker(args: string[], env: Record<string, string> = {}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('docker', [...COMPOSE, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`docker ${args.join(' ')} exited with ${code}`)),
    );
  });
}

function connect(database: string): Db {
  return createDb({ databaseUrl: `${PG_URL}/${database}`, onPoolError: () => undefined });
}

async function waitFor(
  what: string,
  check: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await check()) return;
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline)
      throw new Error(`${what} did not come up within ${timeoutMs / 1000} s`);
    await sleep(1_000);
  }
}

async function waitForDatabase(): Promise<void> {
  await waitFor(
    'PostgreSQL',
    async () => {
      const db = connect('manqi_load');
      try {
        await sql`select 1`.execute(db);
        return true;
      } finally {
        await db.destroy();
      }
    },
    120_000,
  );
}

// --- 1. Data --------------------------------------------------------------------------------

async function generate(seed: number): Promise<void> {
  log('Generating the reference data (PostgreSQL limits raised while generating)…');
  await docker(['down', '-v']);
  await docker(['up', '-d', 'postgres'], { MANQI_LOAD_PG_CPUS: '4', MANQI_LOAD_PG_MEMORY: '8g' });
  await waitForDatabase();
  const db = connect('manqi_load');
  try {
    await migrateToLatest(db);
    await generateLoadData(db, { seed, now: new Date(), log });
    await db
      .insertInto('settings')
      .values({ setting_key: 'load_test', setting_value: JSON.stringify({ seed }) })
      .execute();
    log('  VACUUM ANALYZE…');
    await sql`vacuum analyze`.execute(db);
    const size = await sql<{
      size: string;
    }>`select pg_size_pretty(pg_database_size('manqi_load')) as size`.execute(db);
    log(`  database size ${size.rows[0]?.size}`);
  } finally {
    await db.destroy();
  }
}

async function startLimited(): Promise<void> {
  log('Starting PostgreSQL (1 CPU / 3 GB, cold cache) and ManQI (1 CPU / 1 GB)…');
  await docker(['stop', 'manqi']).catch(() => undefined);
  await docker(['up', '-d', '--force-recreate', 'postgres']);
  await waitForDatabase();
  await docker(['up', '-d', '--build', '--force-recreate', 'manqi']);
  await waitFor('ManQI', async () => (await fetch(`${BASE}/health/ready`)).status === 200, 300_000);
}

// --- 2. Facts for the traffic ----------------------------------------------------------------

type Facts = {
  sites: SiteFacts[];
  users: LoadUser[];
  admin: LoadUser;
  gatewaySensors: Map<string, GatewaySensor[]>;
};

async function readFacts(seed: number): Promise<Facts> {
  const db = connect('manqi_load');
  try {
    const marker = await db
      .selectFrom('settings')
      .select('setting_value')
      .where('setting_key', '=', 'load_test')
      .executeTakeFirst();
    if ((marker?.setting_value as { seed?: number } | undefined)?.seed !== seed) {
      throw new Error(`manqi_load was not generated with --seed ${seed}; run without --keep`);
    }
    const categories = (
      await db
        .selectFrom('lookups')
        .select('id')
        .where('category', '=', 'work_category')
        .where('archived_at', 'is', null)
        .execute()
    ).map((c) => c.id);
    const sites: SiteFacts[] = [];
    const gatewaySensors = new Map<string, GatewaySensor[]>();
    for (const s of LOAD_SITES) {
      const site = await db
        .selectFrom('sites')
        .select(['id', 'code'])
        .where('code', '=', s.code)
        .executeTakeFirstOrThrow();
      const r = createRandom(seed);
      const wos = await sql<{ id: string }>`
        select id from work_orders where site_id = ${site.id} order by md5(id::text || ${String(seed)}) limit 2000`.execute(
        db,
      );
      const sensors = await db
        .selectFrom('sensors as s')
        .innerJoin('assets as a', 'a.id', 's.asset_id')
        .select([
          's.id',
          's.sensor_key',
          's.last_value',
          'a.id as asset_id',
          'a.code as asset_code',
        ])
        .where('s.site_id', '=', site.id)
        .orderBy('a.code')
        .orderBy('s.sensor_key')
        .execute();
      const others = await sql<{ id: string }>`
        select id from assets where site_id = ${site.id} and kind = 'equipment' and archived_at is null
        order by md5(id::text || ${String(seed)}) limit 500`.execute(db);
      const names = await sql<{
        name: string;
      }>`select distinct split_part(name, ' ', 1) as name from assets where site_id = ${site.id}`.execute(
        db,
      );
      sites.push({
        id: site.id,
        code: site.code,
        wos: wos.rows.map((w) => w.id),
        assets: [...new Set([...sensors.map((x) => x.asset_id), ...others.rows.map((a) => a.id)])],
        sensors: sensors.map((x) => x.id),
        categories,
        searchTerms: [
          ...names.rows.map((n) => n.name.toLowerCase()),
          'leak',
          'noise',
          `${s.prefix}-PUMP-0`,
          r.pick(['inspect', 'filter', 'belt']),
        ],
      });
      gatewaySensors.set(
        site.id,
        sensors.map((x) => ({
          id: x.id,
          asset: x.asset_code,
          key: x.sensor_key,
          base: x.last_value ?? 50,
        })),
      );
    }
    const rows = await db
      .selectFrom('users')
      .leftJoin('user_sites', 'user_sites.user_id', 'users.id')
      .select(['users.email', 'users.role', 'user_sites.site_id'])
      .where('users.email', 'like', 'load-%')
      .orderBy('users.email')
      .execute();
    const all: LoadUser[] = rows.map((u) => ({
      email: u.email,
      role: u.role as LoadUser['role'],
      site: sites.find((s) => s.id === u.site_id) ?? null,
    }));
    // 25 concurrent users (B-104 point 2): 15 technicians (3 per site), 6 managers, 2 admins, 2 requesters.
    const take = (role: LoadUser['role'], perSite: number | null, total: number) => {
      const chosen: LoadUser[] = [];
      for (const site of perSite === null ? [null] : sites) {
        chosen.push(
          ...all
            .filter((u) => u.role === role && (site === null || u.site?.id === site.id))
            .slice(0, perSite ?? total),
        );
      }
      return chosen.slice(0, total);
    };
    const users = [
      ...take('technician', 3, 15),
      ...take('manager', 2, 6),
      ...take('admin', null, 2),
      ...take('requester', 1, 2),
    ];
    const admin = all.find((u) => u.role === 'admin');
    if (users.length !== 25 || !admin)
      throw new Error(`Expected 25 load users, found ${users.length}`);
    return { sites, users, admin, gatewaySensors };
  } finally {
    await db.destroy();
  }
}

// --- 3. Phases ------------------------------------------------------------------------------

type IngestReport = {
  accepted: number;
  duplicates: number;
  rejected: Record<string, number>;
  rate_limited: number;
};

async function ingestReports(admin: Client, ids: string[]): Promise<IngestReport> {
  const total: IngestReport = { accepted: 0, duplicates: 0, rejected: {}, rate_limited: 0 };
  for (const id of ids) {
    const res = await fetch(`${BASE}/api/v1/api-keys/${id}/ingest-report`, {
      headers: { cookie: admin.cookie },
    });
    const r = (await res.json()) as IngestReport;
    total.accepted += r.accepted;
    total.duplicates += r.duplicates;
    total.rate_limited += r.rate_limited;
    for (const [code, n] of Object.entries(r.rejected))
      total.rejected[code] = (total.rejected[code] ?? 0) + n;
  }
  return total;
}

function diffReports(after: IngestReport, before: IngestReport): IngestReport {
  const rejected: Record<string, number> = {};
  for (const [code, n] of Object.entries(after.rejected)) {
    const d = n - (before.rejected[code] ?? 0);
    if (d !== 0) rejected[code] = d;
  }
  return {
    accepted: after.accepted - before.accepted,
    duplicates: after.duplicates - before.duplicates,
    rejected,
    rate_limited: after.rate_limited - before.rate_limited,
  };
}

async function containerStats(): Promise<string> {
  try {
    const { stdout } = await run('docker', [
      'stats',
      '--no-stream',
      '--format',
      '{{.Name}}: CPU {{.CPUPerc}}, memory {{.MemUsage}}',
    ]);
    return stdout
      .split('\n')
      .filter((l) => l.startsWith('manqi-load-'))
      .join('; ');
  } catch {
    return 'unavailable';
  }
}

type PhaseResult = {
  phase: Phase;
  judged: boolean;
  started_at: string;
  measured_s: number;
  series: SeriesSummary[];
  ingest: {
    readings_per_s_target: number;
    sent: number;
    sent_per_s: number;
    counters: IngestCounters;
    report: IngestReport;
  };
  bursts: BurstResult[];
  containers: string;
};

async function runPhase(
  phase: Phase,
  facts: Facts,
  clients: Client[],
  admin: Client,
  keyIds: string[],
  gateways: Gateway[],
  options: { seed: number; warmupS: number; durationS: number },
): Promise<PhaseResult> {
  const load = PHASE_LOAD[phase];
  const stats: Stats = createStats();
  const start = Date.now();
  stats.measureFrom = start + options.warmupS * 1000;
  const until = stats.measureFrom + options.durationS * 1000;
  const today = new Date().toISOString().slice(0, 10);
  log(`Phase ${phase}: ${options.warmupS} s warm-up, ${options.durationS} s measured…`);
  const ctxFor = (i: number): Ctx => ({
    base: BASE,
    stats,
    r: createRandom(options.seed * 1000 + i),
    sites: facts.sites,
    today,
  });
  const counters = createIngestCounters();
  const before = await ingestReports(admin, keyIds);
  const sentBefore = { value: 0 };
  const bursts: BurstResult[] = [];
  let containers = '';

  const users = clients.map((client, i) =>
    runUser(ctxFor(i), client, { thinkMs: load.thinkMs, until }),
  );
  const ingest = runIngest(ctxFor(100), gateways, load.readingsPerSecond, until, counters);
  const extras = (async () => {
    await sleep(options.warmupS * 1000);
    sentBefore.value = counters.sent;
    let channel: 'rest' | 'mqtt' = 'rest';
    while (Date.now() < until - 15_000) {
      const next = Date.now() + 60_000;
      if (load.bursts) {
        bursts.push(await burst(ctxFor(200), gateways, channel, counters));
        channel = channel === 'rest' ? 'mqtt' : 'rest';
      }
      if (!containers && Date.now() > stats.measureFrom + (options.durationS * 1000) / 2) {
        containers = await containerStats();
      }
      await sleep(Math.max(0, Math.min(next, until - 15_000) - Date.now()));
    }
  })();
  await Promise.all([...users, ingest, extras]);
  await sleep(2_000);
  const after = await ingestReports(admin, keyIds);
  const sent = counters.sent - sentBefore.value;
  return {
    phase,
    judged: load.judged,
    started_at: new Date(start).toISOString(),
    measured_s: options.durationS,
    series: summarize(stats, load.judged),
    ingest: {
      readings_per_s_target: load.readingsPerSecond,
      sent: counters.sent,
      sent_per_s: Math.round((sent / options.durationS) * 10) / 10,
      counters,
      report: diffReports(after, before),
    },
    bursts,
    containers: containers || (await containerStats()),
  };
}

// --- 4. Report ------------------------------------------------------------------------------

const ms = (v: number | null) => (v === null ? '–' : `${Math.round(v)}`);

function markdown(
  results: PhaseResult[],
  extra: { stored: number; sent: number; slow: string[]; environment: string },
): string {
  const lines: string[] = [
    `# ManQI load test — ${new Date().toISOString()}`,
    '',
    extra.environment,
    '',
  ];
  for (const r of results) {
    lines.push(`## Phase ${r.phase}${r.judged ? '' : ' (information only)'}`, '');
    lines.push(
      `Started ${r.started_at}, measured ${r.measured_s} s. Containers mid-phase: ${r.containers}`,
      '',
    );
    lines.push('| Endpoint | Target | n | Errors | p50 ms | p95 ms | p99 ms | max ms | Result |');
    lines.push('|---|---|--:|--:|--:|--:|--:|--:|---|');
    for (const s of r.series) {
      const target = s.target_ms === null ? s.target : `p95 < ${s.target_ms} ms`;
      const result = s.pass === null ? '' : s.pass ? 'pass' : '**FAIL**';
      const errors =
        s.errors === 0
          ? '0'
          : `${s.errors} (${Object.entries(s.codes)
              .map(([c, n]) => `${c}×${n}`)
              .join(', ')})`;
      lines.push(
        `| ${s.name} | ${target} | ${s.count} | ${errors} | ${ms(s.p50)} | ${ms(s.p95)} | ${ms(s.p99)} | ${ms(s.max)} | ${result} |`,
      );
    }
    const i = r.ingest;
    lines.push(
      '',
      `Ingestion: target ${i.readings_per_s_target} readings/s, sent ${i.sent_per_s}/s while measured; ManQI counted ${i.report.accepted} accepted, ${i.report.duplicates} duplicates, ${i.report.rate_limited} rate-limited, rejected ${JSON.stringify(i.report.rejected)}; REST errors ${JSON.stringify(i.counters.restErrors)}, MQTT errors ${i.counters.mqttErrors}.`,
    );
    if (r.bursts.length > 0) {
      lines.push(
        '',
        '| Burst | Readings | Time to last acknowledgement ms | Errors |',
        '|---|--:|--:|--:|',
      );
      for (const b of r.bursts)
        lines.push(`| ${b.channel} | ${b.readings} | ${Math.round(b.ms)} | ${b.errors} |`);
    }
    lines.push('');
  }
  lines.push(
    '## Stored readings',
    '',
    `Readings sent during the run: ${extra.sent}; new rows in \`readings\`: ${extra.stored}.`,
    '',
  );
  lines.push(
    '## Statements logged as slower than 100 ms (top 30 by count)',
    '',
    '```',
    ...extra.slow,
    '```',
    '',
  );
  return lines.join('\n');
}

async function slowStatements(since: Date): Promise<string[]> {
  try {
    const { stdout, stderr } = await run(
      'docker',
      [...COMPOSE, 'logs', '--no-color', '--since', since.toISOString(), 'postgres'],
      { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 },
    );
    const counts = new Map<string, { n: number; max: number; total: number }>();
    for (const line of `${stdout}\n${stderr}`.split('\n')) {
      const m = /duration: ([\d.]+) ms\s+(?:statement|execute [^:]*): (.*)$/.exec(line);
      if (!m) continue;
      const key = (m[2] ?? '').replace(/\s+/g, ' ').slice(0, 220);
      const d = Number(m[1]);
      const c = counts.get(key) ?? { n: 0, max: 0, total: 0 };
      c.n += 1;
      c.max = Math.max(c.max, d);
      c.total += d;
      counts.set(key, c);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1].n - a[1].n)
      .slice(0, 30)
      .map(
        ([k, c]) =>
          `${String(c.n).padStart(6)}× avg ${Math.round(c.total / c.n)} ms, max ${Math.round(c.max)} ms: ${k}`,
      );
  } catch (err) {
    return [`(logs unavailable: ${err instanceof Error ? err.message : String(err)})`];
  }
}

// --- Main -----------------------------------------------------------------------------------

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      phase: { type: 'string', default: 'all' },
      duration: { type: 'string', default: '600' },
      warmup: { type: 'string', default: '120' },
      seed: { type: 'string', default: '1' },
      keep: { type: 'boolean', default: false },
      'leave-running': { type: 'boolean', default: false },
    },
  });
  const phases: Phase[] =
    values.phase === 'all'
      ? [...PHASES]
      : values.phase.split(',').map((p) => {
          if (!(PHASES as readonly string[]).includes(p)) throw new Error(`Unknown phase ${p}`);
          return p as Phase;
        });
  const seed = Number(values.seed);
  const options = { seed, warmupS: Number(values.warmup), durationS: Number(values.duration) };

  if (!values.keep) await generate(seed);
  await startLimited();
  const facts = await readFacts(seed);
  const runStart = new Date();

  const clients = await Promise.all(facts.users.map((u) => signIn(BASE, u)));
  const admin = await signIn(BASE, facts.admin);
  const keys = (await (
    await fetch(`${BASE}/api/v1/api-keys`, { headers: { cookie: admin.cookie } })
  ).json()) as { items: { id: string; prefix: string }[] };
  const gateways: Gateway[] = [];
  const keyIds: string[] = [];
  for (const [i, site] of facts.sites.entries()) {
    const { prefix, key } = loadApiKey(seed, i);
    const id = keys.items.find((k) => k.prefix === prefix)?.id;
    if (!id) throw new Error(`No API key ${prefix}`);
    keyIds.push(id);
    gateways.push(
      await connectGateway(MQTT_URL, site.id, key, prefix, facts.gatewaySensors.get(site.id) ?? []),
    );
  }

  const results: PhaseResult[] = [];
  try {
    for (const phase of phases)
      results.push(await runPhase(phase, facts, clients, admin, keyIds, gateways, options));
  } finally {
    await Promise.all(gateways.map((g) => g.mqtt.endAsync()));
  }

  await sleep(3_000);
  const db = connect('manqi_load');
  // Every reading of the run is stamped after its start (burst readings at most 45 s back, after the warm-up).
  const stored = await sql<{
    n: number;
  }>`select count(*)::int as n from readings where at >= ${runStart}`.execute(db);
  await db.destroy();
  const sent = results.reduce((sum, r) => sum + r.ingest.counters.sent, 0);
  const environment = [
    `Reference workload (ARCHITECTURE §14): ${WORKLOAD.sites} sites, 100 users (25 concurrent), ${WORKLOAD.assets} assets, ${WORKLOAD.workOrders} work orders, ${WORKLOAD.sensors} sensors with ${WORKLOAD.readingDays} days of readings.`,
    `Docker limits (compose.load.yaml): ManQI 1 CPU / 1 GB, PostgreSQL 1 CPU / 3 GB with the image's default configuration; load generator on the host. Seed ${seed}.`,
  ].join(' ');
  const slow = await slowStatements(runStart);
  const report = markdown(results, { stored: stored.rows[0]?.n ?? 0, sent, slow, environment });
  const dir = path.join(ROOT, 'data', 'load');
  await mkdir(dir, { recursive: true });
  const stamp = runStart.toISOString().replace(/[:.]/g, '-');
  await writeFile(path.join(dir, `load-${stamp}.md`), report);
  await writeFile(
    path.join(dir, `load-${stamp}.json`),
    JSON.stringify({ environment, results, stored: stored.rows[0]?.n, sent, slow }, null, 2),
  );
  log(report);
  log(`Written to data/load/load-${stamp}.md and .json`);
  if (!values['leave-running']) await docker(['stop']);
  else log('Containers left running: docker compose -f compose.load.yaml stop');
}

main().catch((err) => {
  process.stderr.write(
    `load: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
});
