import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../../src/server/app.ts';
import { createDb } from '../../src/server/db/connection.ts';
import { createSetupState } from '../../src/server/modules/setup/service.ts';
import { AppError } from '../../src/shared/errors.ts';
import { createTestDb, TEST_DATABASE_URL } from '../helpers/testDatabase.ts';

type LogLine = Record<string, unknown> & { level: number; msg: string };

function captureLogs() {
  const lines: LogLine[] = [];
  return { lines, stream: { write: (line: string) => lines.push(JSON.parse(line)) } };
}

const db = createTestDb();
const logs = captureLogs();
const LAST_TICK = new Date('2026-11-14T10:00:00.000Z');
const ticked = { lastTickAt: () => LAST_TICK };
const SCHEDULER_OK = { status: 'ok', last_tick_at: '2026-11-14T10:00:00.000Z' };
let dataDir: string;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'manqi-app-test-'));
  app = buildApp({
    db,
    databaseUrl: TEST_DATABASE_URL,
    dataDir,
    webDir: path.join(dataDir, 'no-web-build'),
    scheduler: ticked,
    logLevel: 'info',
    https: null,
    now: () => new Date(),
    setup: createSetupState(),
    publicUrl: 'http://localhost:3000',
    portalUrl: 'http://localhost:3000',
    trustProxy: [],
    logStream: logs.stream,
  });

  // Routes that exercise the error handler and logging; real modules register theirs the same way.
  app.get('/test/app-error', () => {
    throw new AppError('NOT_FOUND', 'Asset not found', { code: 'PUMP-01' });
  });
  app.get('/test/client-error/:status', (request) => {
    const { status } = request.params as { status: string };
    throw Object.assign(new Error(`Plugin error ${status}`), { statusCode: Number(status) });
  });
  app.post('/test/validate', (request) => {
    z.object({ name: z.string().min(1), qty: z.number() }).parse(request.body);
    return { ok: true };
  });
  app.get('/test/crash', () => {
    throw new Error('internal detail that must not reach the client');
  });
  app.post('/test/echo', (request) => request.body);
  app.get('/test/log-secrets', (request) => {
    request.log.info(
      { headers: request.headers, password: 'pw-1', user: { token: 'tok-1', name: 'Ann' } },
      'logging secrets on purpose',
    );
    return {};
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await db.destroy();
  await rm(dataDir, { recursive: true, force: true });
});

describe('/health', () => {
  test('liveness answers ok and is not logged at info level', async () => {
    const before = logs.lines.length;
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    expect(logs.lines.slice(before)).toEqual([]);
  });

  test('readiness reports the database, the data directory and the scheduler', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toEqual({
      status: 'ready',
      checks: {
        database: { status: 'ok' },
        data_dir: { status: 'ok', free_bytes: expect.any(Number) },
        scheduler: SCHEDULER_OK,
        mqtt: { status: 'ok' },
      },
    });
    expect(body.checks.data_dir.free_bytes).toBeGreaterThan(0);
  });

  test('readiness is 503 when the scheduler has never ticked', async () => {
    const other = buildApp({
      db,
      databaseUrl: TEST_DATABASE_URL,
      dataDir,
      webDir: dataDir,
      scheduler: { lastTickAt: () => null },
      logLevel: 'silent',
      https: null,
      now: () => new Date(),
      setup: createSetupState(),
      publicUrl: 'http://localhost:3000',
      portalUrl: 'http://localhost:3000',
      trustProxy: [],
    });
    try {
      const res = await other.inject({ method: 'GET', url: '/health/ready' });
      expect(res.statusCode).toBe(503);
      expect(res.json().checks.scheduler).toEqual({ status: 'error', last_tick_at: null });
    } finally {
      await other.close();
    }
  });

  test('readiness is 503 while MQTT is not running (B-91)', async () => {
    let listening = false;
    const other = buildApp({
      db,
      databaseUrl: TEST_DATABASE_URL,
      dataDir,
      webDir: dataDir,
      scheduler: ticked,
      logLevel: 'silent',
      https: null,
      now: () => new Date(),
      setup: createSetupState(),
      publicUrl: 'http://localhost:3000',
      portalUrl: 'http://localhost:3000',
      trustProxy: [],
      mqtt: { ok: () => listening },
    });
    try {
      const down = await other.inject({ method: 'GET', url: '/health/ready' });
      expect(down.statusCode).toBe(503);
      expect(down.json().checks.mqtt).toEqual({ status: 'error' });
      listening = true;
      const up = await other.inject({ method: 'GET', url: '/health/ready' });
      expect(up.statusCode).toBe(200);
    } finally {
      await other.close();
    }
  });

  test('readiness is 503 when the database is unreachable, without leaking details', async () => {
    const deadUrl = 'postgres://manqi:pw@127.0.0.1:1/manqi';
    const deadDb = createDb({ databaseUrl: deadUrl, onPoolError: () => {} });
    const own = captureLogs();
    const other = buildApp({
      db: deadDb,
      databaseUrl: deadUrl,
      dataDir,
      webDir: dataDir,
      scheduler: ticked,
      logLevel: 'info',
      https: null,
      now: () => new Date(),
      setup: createSetupState(),
      publicUrl: 'http://localhost:3000',
      portalUrl: 'http://localhost:3000',
      trustProxy: [],
      logStream: own.stream,
    });
    try {
      const res = await other.inject({ method: 'GET', url: '/health/ready' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({
        status: 'not_ready',
        checks: {
          database: { status: 'error' },
          data_dir: { status: 'ok', free_bytes: expect.any(Number) },
          scheduler: SCHEDULER_OK,
          mqtt: { status: 'ok' },
        },
      });
      expect(res.body).not.toMatch(/ECONNREFUSED|127\.0\.0\.1/);
      expect(own.lines.some((l) => l.level === 40 && l.check === 'database')).toBe(true);
    } finally {
      await other.close();
      await deadDb.destroy();
    }
  });

  test('readiness is 503 when the data directory is missing', async () => {
    const own = captureLogs();
    const other = buildApp({
      db,
      databaseUrl: TEST_DATABASE_URL,
      dataDir: path.join(dataDir, 'does-not-exist'),
      webDir: dataDir,
      scheduler: ticked,
      logLevel: 'error',
      https: null,
      now: () => new Date(),
      setup: createSetupState(),
      publicUrl: 'http://localhost:3000',
      portalUrl: 'http://localhost:3000',
      trustProxy: [],
      logStream: own.stream,
    });
    try {
      const res = await other.inject({ method: 'GET', url: '/health/ready' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({
        status: 'not_ready',
        checks: {
          database: { status: 'ok' },
          data_dir: { status: 'error' },
          scheduler: SCHEDULER_OK,
          mqtt: { status: 'ok' },
        },
      });
      // The check failure is a warning; with MANQI_LOG_LEVEL=error it must stay quiet.
      expect(own.lines).toEqual([]);
    } finally {
      await other.close();
    }
  });
});

describe('error responses', () => {
  test('AppError keeps its status, code, message and details', async () => {
    const res = await app.inject({ method: 'GET', url: '/test/app-error' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Asset not found', details: { code: 'PUMP-01' } },
    });
  });

  test('zod validation errors become 400 VALIDATION_FAILED with field paths', async () => {
    const res = await app.inject({ method: 'POST', url: '/test/validate', payload: { name: '' } });
    expect(res.statusCode).toBe(400);
    const { error } = res.json();
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toBe('The request is invalid.');
    expect(error.details.issues.map((i: { path: string }) => i.path)).toEqual(['name', 'qty']);
    for (const issue of error.details.issues) expect(issue.message).toEqual(expect.any(String));
  });

  test('unexpected errors become 500 INTERNAL_ERROR and are logged, not returned', async () => {
    const res = await app.inject({ method: 'GET', url: '/test/crash' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error', details: {} },
    });
    const logged = logs.lines.find((l) => l.level === 50);
    expect(logged?.err).toMatchObject({
      message: 'internal detail that must not reach the client',
    });
  });

  test('malformed JSON is 400 BAD_REQUEST', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/test/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{"broken":',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_REQUEST');
  });

  test('unsupported content type is 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/test/echo',
      headers: { 'content-type': 'application/xml' },
      payload: '<a/>',
    });
    expect(res.statusCode).toBe(415);
    expect(res.json().error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  test('a body over the limit is 413 PAYLOAD_TOO_LARGE', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/test/echo',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ text: 'x'.repeat(1024 * 1024 + 1) }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  test('client errors from Fastify plugins keep their status and get a stable code', async () => {
    const expected: Record<string, string> = {
      '400': 'BAD_REQUEST',
      '401': 'UNAUTHENTICATED',
      '403': 'FORBIDDEN',
      '409': 'VERSION_CONFLICT',
      '418': 'BAD_REQUEST',
      '429': 'RATE_LIMITED',
    };
    for (const [status, code] of Object.entries(expected)) {
      const res = await app.inject({ method: 'GET', url: `/test/client-error/${status}` });
      expect(res.statusCode).toBe(Number(status));
      expect(res.json()).toEqual({
        error: { code, message: `Plugin error ${status}`, details: {} },
      });
    }
  });

  test('an unknown route is 404 NOT_FOUND', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Route GET /api/v1/nope not found', details: {} },
    });
  });

  test('a valid JSON request passes through', async () => {
    const res = await app.inject({ method: 'POST', url: '/test/echo', payload: { a: 1 } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ a: 1 });
  });
});

describe('security headers', () => {
  test('are set on normal, not-found and error responses', async () => {
    for (const url of ['/health', '/nope', '/test/crash']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.headers['content-security-policy'], url).toContain("default-src 'self'");
      expect(res.headers['x-content-type-options'], url).toBe('nosniff');
      expect(res.headers['referrer-policy'], url).toBe('same-origin');
      expect(res.headers['strict-transport-security'], url).toBeUndefined();
    }
  });
});

describe('request logging', () => {
  test('logs each request and its result as JSON lines', async () => {
    const before = logs.lines.length;
    await app.inject({ method: 'POST', url: '/test/echo', payload: { a: 1 } });
    const lines = logs.lines.slice(before);
    expect(lines.map((l) => l.msg)).toEqual(['incoming request', 'request completed']);
    expect(lines[0]?.req).toMatchObject({ method: 'POST', url: '/test/echo' });
    expect(lines[1]?.res).toMatchObject({ statusCode: 200 });
  });

  test('redacts credentials and secret fields', async () => {
    await app.inject({
      method: 'GET',
      url: '/test/log-secrets',
      headers: { authorization: 'Bearer mq_abc_secret', cookie: 'manqi_session=s3cret' },
    });
    const line = logs.lines.find((l) => l.msg === 'logging secrets on purpose');
    expect(line).toMatchObject({
      headers: { authorization: '[REDACTED]', cookie: '[REDACTED]' },
      password: '[REDACTED]',
      user: { token: '[REDACTED]', name: 'Ann' },
    });
    expect(JSON.stringify(logs.lines)).not.toMatch(/mq_abc_secret|s3cret|pw-1|tok-1/);
  });
});
