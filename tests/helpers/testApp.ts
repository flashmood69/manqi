// The app under test (ARCHITECTURE §15): buildApp() on its own migrated PostgreSQL database
// and a temporary data directory. One per test file:
//
//   let t: TestApp;
//   beforeAll(async () => { t = await createTestApp(); });
//   afterAll(() => t.close());
//   … await t.app.inject({ method: 'GET', url: '/health/ready' })

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { type AppOptions, buildApp } from '../../src/server/app.ts';
import type { Db } from '../../src/server/db/connection.ts';
import { createSetupState } from '../../src/server/modules/setup/service.ts';
import { createMigratedDatabase } from './testDatabase.ts';

export type TestApp = {
  app: FastifyInstance;
  db: Db;
  /** Connection URL of this test file's database. */
  databaseUrl: string;
  dataDir: string;
  /** Closes the app, drops the database and removes the data directory. */
  close: () => Promise<void>;
};

/** A scheduler that has ticked, so /health/ready is "ready" without running jobs. */
export const TICKED_SCHEDULER = { lastTickAt: () => new Date('2026-11-14T10:00:00.000Z') };

export type TestAppOptions = Partial<
  Pick<
    AppOptions,
    | 'logLevel'
    | 'logStream'
    | 'scheduler'
    | 'webDir'
    | 'now'
    | 'publicUrl'
    | 'portalUrl'
    | 'trustProxy'
    | 'liveEvents'
    | 'push'
    | 'backup'
    | 'timeZone'
  >
> & {
  /** Opens first-run setup with this token (default: setup closed). */
  setupToken?: string;
  /** Called for every route the app registers (e.g. to list them all). */
  onRoute?: (route: { method: string | string[]; url: string }) => void;
};

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const database = await createMigratedDatabase();
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'manqi-test-'));
  const app = buildApp({
    db: database.db,
    databaseUrl: database.url,
    dataDir,
    webDir: options.webDir ?? path.join(dataDir, 'no-web-build'),
    scheduler: options.scheduler ?? TICKED_SCHEDULER,
    logLevel: options.logLevel ?? 'silent',
    https: null,
    // Tests that care about time pass a fixed or movable clock.
    now: options.now ?? (() => new Date()),
    publicUrl: options.publicUrl ?? 'http://localhost:3000',
    portalUrl: options.portalUrl ?? options.publicUrl ?? 'http://localhost:3000',
    trustProxy: options.trustProxy ?? [],
    setup: createSetupState(options.setupToken ?? null),
    ...(options.logStream ? { logStream: options.logStream } : {}),
    ...(options.liveEvents ? { liveEvents: options.liveEvents } : {}),
    ...(options.push ? { push: options.push } : {}),
    ...(options.backup ? { backup: options.backup } : {}),
    // Fixed, so tests do not depend on the machine's time zone.
    timeZone: options.timeZone ?? 'UTC',
  });
  // Before ready(): the feature plugins register their routes while the app loads.
  const { onRoute } = options;
  if (onRoute) app.addHook('onRoute', (route) => onRoute(route));
  await app.ready();

  return {
    app,
    db: database.db,
    databaseUrl: database.url,
    dataDir,
    close: async () => {
      await app.close();
      await database.drop();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}
