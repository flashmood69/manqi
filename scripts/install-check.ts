// Clean-install timing test (PRD NFR-08, DECISIONS B-12, B-109): follows docs/OPERATIONS.md
// from an empty folder to the dashboard and times each step.
//
//   npm run test:install                     Docker Compose: clone, .env, build without cache,
//                                            start, first-run setup in a browser
//   npm run test:install -- --native --admin-url postgres://user:pw@host:5432/postgres
//                                            native: clone, npm ci, build:web, prune, settings,
//                                            start with node, first-run setup; the database is
//                                            created (and dropped afterwards) through --admin-url
//   options: --source <git url or folder> (default: this repository's folder, at HEAD),
//            --ref <commit or tag> (default: this folder's HEAD), --keep (leave it running)
//
// The machine prerequisites of the guide (Docker, or PostgreSQL, Node.js and Git) must be
// installed; downloading them is not timed. Typing the settings and the setup form is done by
// the script, so a person's reading and typing time comes on top (B-109).

import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { chromium } from '@playwright/test';
import pg from 'pg';

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const { values: opts } = parseArgs({
  options: {
    native: { type: 'boolean', default: false },
    'admin-url': { type: 'string' },
    source: { type: 'string', default: root },
    ref: { type: 'string' },
    keep: { type: 'boolean', default: false },
  },
});
if (opts.native && !opts['admin-url']) throw new Error('--native needs --admin-url');

const PROJECT = 'manqi-install';
const PORT = opts.native ? 3510 : 3500;
const BASE = `http://localhost:${PORT}`;
const isWindows = process.platform === 'win32';
const npm = isWindows ? 'npm.cmd' : 'npm';

const say = (line: string) => process.stdout.write(`${line}\n`);
const steps: { name: string; seconds: number }[] = [];
const started = performance.now();
async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  process.stdout.write(`${name}… `);
  const result = await fn();
  const seconds = (performance.now() - t0) / 1000;
  steps.push({ name, seconds });
  say(`${seconds.toFixed(1)} s`);
  return result;
}

async function sh(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) {
  return run(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
    shell: isWindows && cmd.endsWith('.cmd'),
  });
}

async function waitFor(what: string, check: () => Promise<boolean>, seconds: number) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const TOKEN = /First-run setup: open \S+ and enter the setup token ([A-Za-z0-9_-]{24})/;
const ref = opts.ref ?? (await sh('git', ['rev-parse', 'HEAD'], root)).stdout.trim();
const dir = await mkdtemp(path.join(tmpdir(), 'manqi-install-'));
const dbName = `manqi_install_${Date.now().toString(36)}`;
const password = randomBytes(18).toString('base64url').replace(/[-_]/g, 'x');
let server: ChildProcess | undefined;
let serverLog = '';

try {
  say(`${opts.native ? 'Native' : 'Docker Compose'} install of ${ref.slice(0, 12)} in ${dir}`);
  await step('Get ManQI (git clone, checkout)', async () => {
    await sh('git', ['clone', '--quiet', opts.source, dir], tmpdir());
    await sh('git', ['checkout', '--quiet', ref], dir);
  });

  if (!opts.native) {
    await step('Create .env', () =>
      writeFile(
        path.join(dir, '.env'),
        [
          `POSTGRES_PASSWORD=${password}`,
          `MANQI_PUBLIC_URL=${BASE}`,
          // Ports of their own, so a development stack on this machine keeps running.
          `MANQI_HOST_PORT=${PORT}`,
          'MANQI_POSTGRES_HOST_PORT=55433',
          'MANQI_MQTT_HOST_PORT=18840',
          '',
        ].join('\n'),
      ),
    );
    // `-p`: compose.yaml names the project `manqi`; a project of its own keeps the test's
    // containers and volumes apart from any other ManQI on this machine.
    const compose = (...args: string[]) => sh('docker', ['compose', '-p', PROJECT, ...args], dir);
    await step('Build the image (no build cache)', () =>
      compose('build', '--no-cache', '--pull', 'manqi'),
    );
    await step('Start (docker compose up -d, healthy)', async () => {
      await compose('up', '-d', '--wait', '--wait-timeout', '300');
    });
    await step('Ready (/health/ready)', () =>
      waitFor('ManQI', async () => (await fetch(`${BASE}/health/ready`)).ok, 120),
    );
    serverLog = (await compose('logs', 'manqi')).stdout;
  } else {
    // An empty npm cache of its own: every package is downloaded, as on a new machine.
    const npmEnv = { npm_config_cache: path.join(dir, '.npm-cache') };
    await step('npm ci (empty npm cache)', () =>
      sh(npm, ['ci', '--no-audit', '--no-fund'], dir, npmEnv),
    );
    await step('npm run build:web', () => sh(npm, ['run', 'build:web'], dir, npmEnv));
    await step('npm prune --omit=dev', () => sh(npm, ['prune', '--omit=dev'], dir, npmEnv));
    const admin = new pg.Client({ connectionString: opts['admin-url'] });
    const databaseUrl = await step('Create the database', async () => {
      await admin.connect();
      await admin.query(`create database ${dbName} encoding 'UTF8' template template0`);
      const url = new URL(opts['admin-url'] as string);
      url.pathname = `/${dbName}`;
      return url.toString();
    });
    const envFile = path.join(dir, 'manqi.env');
    await step('Write the settings file', () =>
      writeFile(
        envFile,
        [
          `MANQI_DATABASE_URL=${databaseUrl}`,
          `MANQI_PUBLIC_URL=${BASE}`,
          `MANQI_PORT=${PORT}`,
          'MANQI_MQTT_PORT=18841',
          `MANQI_DATA_DIR=${path.join(dir, 'data')}`,
          '',
        ].join('\n'),
      ),
    );
    await step('Start (node src/server/main.ts) and ready', async () => {
      server = spawn(process.execPath, [`--env-file=${envFile}`, 'src/server/main.ts'], {
        cwd: dir,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      server.stdout?.on('data', (d: Buffer) => {
        serverLog += d.toString();
      });
      server.stderr?.on('data', (d: Buffer) => {
        serverLog += d.toString();
      });
      await waitFor('ManQI', async () => (await fetch(`${BASE}/health/ready`)).ok, 120);
    });
    await admin.end();
  }

  const token = TOKEN.exec(serverLog)?.[1];
  if (!token) throw new Error(`no setup token in the log:\n${serverLog.slice(-2000)}`);

  await step('First sign-in (/setup in a browser) to the dashboard', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(`${BASE}/setup`);
      await page.getByLabel('Setup token').fill(token);
      await page.getByLabel('Your name').fill('Install Check');
      await page.getByLabel('Email').fill('install-check@example.test');
      await page.getByLabel('Password', { exact: true }).fill('install-check-password');
      await page.getByLabel('Repeat password').fill('install-check-password');
      await page.getByRole('button', { name: 'Create administrator' }).click();
      await page.waitForURL(`${BASE}/`).catch(async (error: unknown) => {
        throw new Error(
          `setup did not reach the dashboard: ${await page.locator('main').textContent()}`,
          {
            cause: error,
          },
        );
      });
      await page.getByRole('heading', { name: 'Dashboard', level: 1 }).waitFor();
    } finally {
      await browser.close();
    }
  });

  const total = (performance.now() - started) / 1000;
  say(`\n| Step | Seconds |\n|---|--:|`);
  for (const s of steps) say(`| ${s.name} | ${s.seconds.toFixed(1)} |`);
  say(
    `| **Total, clone to dashboard** | **${total.toFixed(1)}** (${(total / 60).toFixed(1)} min) |`,
  );
  say(total < 600 ? '\nUnder 10 minutes: pass' : '\n10 minutes or more: FAIL');
  if (total >= 600) process.exitCode = 1;
} finally {
  if (opts.keep) {
    say(`Kept: ${dir} (${BASE})`);
  } else {
    if (server) {
      server.kill('SIGINT');
      await new Promise((r) => setTimeout(r, 3000));
    }
    if (!opts.native) {
      await sh('docker', ['compose', '-p', PROJECT, 'down', '-v'], dir).catch(() => undefined);
    } else {
      const admin = new pg.Client({ connectionString: opts['admin-url'] });
      await admin.connect().then(
        () =>
          admin.query(`drop database if exists ${dbName} with (force)`).finally(() => admin.end()),
        () => undefined,
      );
    }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
