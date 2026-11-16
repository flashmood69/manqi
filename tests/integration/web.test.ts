import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildApp } from '../../src/server/app.ts';
import { createSetupState } from '../../src/server/modules/setup/service.ts';
import { createTestDb, TEST_DATABASE_URL } from '../helpers/testDatabase.ts';

const db = createTestDb();
const HTML = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
const INDEX = '<!doctype html><html><body><div id="root"></div></body></html>';

let tmp: string;
let app: ReturnType<typeof buildApp>;
let notBuilt: ReturnType<typeof buildApp>;

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'manqi-web-test-'));
  const webDir = path.join(tmp, 'web');
  await mkdir(path.join(webDir, 'assets'), { recursive: true });
  await writeFile(path.join(webDir, 'index.html'), INDEX);
  await writeFile(path.join(webDir, 'assets', 'index-abc123.js'), 'console.log(1)');
  await writeFile(path.join(webDir, 'robots.txt'), 'User-agent: *');
  await writeFile(path.join(webDir, 'sw.js'), '(function(){})();');

  const common = {
    db,
    databaseUrl: TEST_DATABASE_URL,
    dataDir: tmp,
    scheduler: { lastTickAt: () => new Date() },
    logLevel: 'silent',
    https: null,
    now: () => new Date(),
    setup: createSetupState(),
    publicUrl: 'http://localhost:3000',
    portalUrl: 'http://localhost:3000',
    trustProxy: [],
  } as const;
  app = buildApp({ ...common, webDir });
  notBuilt = buildApp({ ...common, webDir: path.join(tmp, 'missing') });
  await Promise.all([app.ready(), notBuilt.ready()]);
});

afterAll(async () => {
  await Promise.all([app.close(), notBuilt.close()]);
  await db.destroy();
  await rm(tmp, { recursive: true, force: true });
});

describe('serving the built SPA', () => {
  test('/ serves index.html, never cached', async () => {
    const res = await app.inject({ method: 'GET', url: '/', headers: HTML });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.body).toBe(INDEX);
  });

  test('client-side routes get index.html, so reloads work', async () => {
    for (const url of ['/work-orders', '/work-orders/019a8c7e?tab=history', '/a/PUMP-01']) {
      const res = await app.inject({ method: 'GET', url, headers: HTML });
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).toBe(INDEX);
    }
  });

  test('hashed assets are served and cached for a year', async () => {
    const res = await app.inject({ method: 'GET', url: '/assets/index-abc123.js' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  test('other static files are served without long caching', async () => {
    const res = await app.inject({ method: 'GET', url: '/robots.txt' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  test('the service worker is served as a script and never cached (B-68)', async () => {
    const res = await app.inject({ method: 'GET', url: '/sw.js', headers: { accept: '*/*' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/javascript|^application\/javascript/);
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  test('a missing asset is a JSON 404, not index.html', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/assets/gone-999.js',
      headers: { accept: '*/*' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });

  test('unknown API routes stay JSON 404 even when a browser asks for HTML', async () => {
    for (const url of ['/api', '/api/v1/nope', '/health/nope']) {
      const res = await app.inject({ method: 'GET', url, headers: HTML });
      expect(res.statusCode, url).toBe(404);
      expect(res.json().error.code, url).toBe('NOT_FOUND');
    }
  });

  test('non-GET requests to page URLs are JSON 404', async () => {
    const res = await app.inject({ method: 'POST', url: '/work-orders', headers: HTML });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });

  test('files outside the web directory cannot be reached', async () => {
    for (const url of [
      '/../package.json',
      '/%2e%2e/package.json',
      '/assets/..%2f..%2fpackage.json',
    ]) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).not.toBe(200);
      expect(res.body, url).not.toContain('"name"');
    }
  });

  test('security headers apply to the SPA too', async () => {
    const res = await app.inject({ method: 'GET', url: '/', headers: HTML });
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
  });

  test('health endpoints still answer', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.json()).toEqual({ status: 'ok' });
  });
});

describe('when dist/web has not been built', () => {
  test('page requests explain how to build it', async () => {
    const res = await notBuilt.inject({ method: 'GET', url: '/', headers: HTML });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: {
        code: 'NOT_FOUND',
        message:
          'The web app is not built. Run `npm run build:web`, or use `npm run dev` during development.',
        details: {},
      },
    });
  });

  test('the API and health checks work without it', async () => {
    expect((await notBuilt.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
    const res = await notBuilt.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(res.json().error.message).toBe('Route GET /api/v1/nope not found');
  });
});
