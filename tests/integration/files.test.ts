// The file store and /api/v1/files (M5, ARCHITECTURE §9, §10, DECISIONS A-08, B-47).

import { createHash, randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import { insertSite, insertWorkOrder } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-16T09:00:00.000Z');

let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
let admin: SignedIn;
let techA: SignedIn;
let otherTechA: SignedIn;
let requesterA: SignedIn;
let managerB: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  siteA = await insertSite(t.db, { code: 'ALPHA' });
  siteB = await insertSite(t.db, { code: 'BRAVO' });
  admin = await signedIn(t.db, 'admin');
  techA = await signedIn(t.db, 'technician', [siteA.id]);
  otherTechA = await signedIn(t.db, 'technician', [siteA.id]);
  requesterA = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
});
afterAll(() => t.close());

function jpeg(size = 2048): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(size - 4)]);
}

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  randomBytes(100),
]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

function put(id: string, who: SignedIn | null, body: Buffer, type = 'image/jpeg') {
  return t.app.inject({
    method: 'PUT',
    url: `/api/v1/files/${id}`,
    headers: { ...(who ? who.headers : SAME_ORIGIN), 'content-type': type },
    payload: body,
  });
}

function get(id: string, who: SignedIn | null) {
  return t.app.inject({
    method: 'GET',
    url: `/api/v1/files/${id}`,
    headers: who ? who.headers : SAME_ORIGIN,
  });
}

async function auditCount(id: string): Promise<number> {
  const rows = await t.db
    .selectFrom('audit_events')
    .select('id')
    .where('entity_type', '=', 'file')
    .where('entity_id', '=', id)
    .execute();
  return rows.length;
}

/** Every file below the store's root, as paths relative to it. */
async function storedFiles(): Promise<string[]> {
  const root = path.join(t.dataDir, 'files');
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
}

describe('upload and download', () => {
  test('stores a file under a generated name and serves it back to its uploader', async () => {
    const id = newId();
    const body = jpeg();
    const res = await put(id, techA, body);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({
      id,
      mime_type: 'image/jpeg',
      size_bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
      owner_type: null,
      owner_id: null,
      site_id: null,
      uploaded_by: techA.user.id,
      created_at: NOW.toISOString(),
    });

    const row = await t.db
      .selectFrom('files')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(row.storage_path).toMatch(/^2026\/11\/[0-9a-f-]{36}$/);
    expect(row.storage_path).not.toContain(id);
    expect(await readFile(path.join(t.dataDir, 'files', row.storage_path))).toEqual(body);
    expect(await auditCount(id)).toBe(1);

    const down = await get(id, techA);
    expect(down.statusCode).toBe(200);
    expect(down.rawPayload).toEqual(body);
    expect(down.headers['content-type']).toBe('image/jpeg');
    expect(down.headers['content-length']).toBe(String(body.length));
    expect(down.headers['content-disposition']).toBe(`inline; filename="${id}.jpg"`);
    expect(down.headers['x-content-type-options']).toBe('nosniff');
    expect(down.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(down.headers['cache-control']).toBe('private, max-age=3600');
  });

  test('accepts PNG and PDF; a PDF is offered as an attachment', async () => {
    const png = newId();
    expect((await put(png, requesterA, PNG, 'image/png')).statusCode).toBe(201);
    const pdf = newId();
    expect((await put(pdf, requesterA, PDF, 'application/pdf; charset=binary')).statusCode).toBe(
      201,
    );
    const down = await get(pdf, requesterA);
    expect(down.statusCode).toBe(200);
    expect(down.headers['content-disposition']).toBe(`attachment; filename="${pdf}.pdf"`);
    expect(down.rawPayload).toEqual(PDF);
  });
});

describe('idempotency', () => {
  test('a retry returns the stored file and records nothing', async () => {
    const id = newId();
    const body = jpeg();
    expect((await put(id, techA, body)).statusCode).toBe(201);
    const filesBefore = await storedFiles();

    const retry = await put(id, techA, body);
    expect(retry.statusCode).toBe(200);
    expect(retry.json().id).toBe(id);
    expect(await auditCount(id)).toBe(1);
    expect(await storedFiles()).toEqual(filesBefore);
    const rows = await t.db.selectFrom('files').select('id').where('id', '=', id).execute();
    expect(rows).toHaveLength(1);
  });

  test('the same id with other content or from another user is refused', async () => {
    const id = newId();
    const body = jpeg();
    expect((await put(id, techA, body)).statusCode).toBe(201);
    const filesBefore = await storedFiles();

    const other = await put(id, techA, jpeg());
    expect(other.statusCode).toBe(409);
    expect(other.json().error.code).toBe('FILE_ID_TAKEN');
    const thief = await put(id, otherTechA, body);
    expect(thief.statusCode).toBe(409);
    expect(thief.json().error.code).toBe('FILE_ID_TAKEN');
    expect(await auditCount(id)).toBe(1);
    expect(await storedFiles()).toEqual(filesBefore);
  });
});

describe('validation', () => {
  async function expectError(res: { statusCode: number; json: () => unknown }, status: number) {
    expect(res.statusCode).toBe(status);
    return (res.json() as { error: { code: string } }).error.code;
  }

  test('refuses a bad id, an empty body, wrong types and oversized files; stores nothing', async () => {
    const before = await storedFiles();
    const bad = await t.app.inject({
      method: 'PUT',
      url: '/api/v1/files/not-a-uuid',
      headers: { ...techA.headers, 'content-type': 'image/jpeg' },
      payload: jpeg(),
    });
    expect(await expectError(bad, 400)).toBe('VALIDATION_FAILED');
    expect(await expectError(await put(newId(), techA, Buffer.alloc(0)), 400)).toBe(
      'VALIDATION_FAILED',
    );
    // Declared type and content disagree, or the content is not on the allow-list.
    expect(await expectError(await put(newId(), techA, PNG, 'image/jpeg'), 415)).toBe(
      'UNSUPPORTED_MEDIA_TYPE',
    );
    expect(await expectError(await put(newId(), techA, Buffer.from('GIF89a....')), 415)).toBe(
      'UNSUPPORTED_MEDIA_TYPE',
    );
    expect(
      await expectError(
        await put(newId(), techA, Buffer.from('<svg xmlns="x"/>'), 'image/svg+xml'),
        415,
      ),
    ).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(
      await expectError(await put(newId(), techA, jpeg(), 'application/octet-stream'), 415),
    ).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(
      await expectError(await put(newId(), techA, Buffer.from('{}'), 'application/json'), 415),
    ).toBe('UNSUPPORTED_MEDIA_TYPE');
    // 10 MB is the limit (B-47).
    expect((await put(newId(), techA, jpeg(10 * 1024 * 1024))).statusCode).toBe(201);
    expect(await expectError(await put(newId(), techA, jpeg(10 * 1024 * 1024 + 1)), 413)).toBe(
      'PAYLOAD_TOO_LARGE',
    );
    expect((await storedFiles()).length).toBe(before.length + 1);
  });
});

describe('access', () => {
  test('signed out: 401 for upload and download; cross-site uploads are refused', async () => {
    const id = newId();
    expect((await put(id, null, jpeg())).statusCode).toBe(401);
    expect(await t.db.selectFrom('files').select('id').where('id', '=', id).execute()).toEqual([]);
    expect((await get(newId(), null)).statusCode).toBe(401);
    const cross = await t.app.inject({
      method: 'PUT',
      url: `/api/v1/files/${id}`,
      headers: { ...techA.headers, origin: 'https://evil.example', 'content-type': 'image/jpeg' },
      payload: jpeg(),
    });
    expect(cross.statusCode).toBe(403);
  });

  test('a file not attached yet is readable by its uploader only', async () => {
    const id = newId();
    expect((await put(id, techA, jpeg())).statusCode).toBe(201);
    expect((await get(id, techA)).statusCode).toBe(200);
    for (const who of [otherTechA, requesterA, managerB, admin]) {
      const res = await get(id, who);
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('NOT_FOUND');
    }
    expect((await get(newId(), techA)).statusCode).toBe(404);
  });

  test('an attached file is readable by those who may view its owner, on its site', async () => {
    const id = newId();
    expect((await put(id, techA, jpeg())).statusCode).toBe(201);
    const wo = await insertWorkOrder(t.db, { site_id: siteA.id });
    // Attaching comes with photos on work orders; here the row is set directly.
    await t.db
      .updateTable('files')
      .set({ owner_type: 'work_order', owner_id: wo.id, site_id: siteA.id })
      .where('id', '=', id)
      .execute();

    for (const who of [techA, otherTechA, admin]) expect((await get(id, who)).statusCode).toBe(200);
    // Requesters cannot view work orders; a manager of another site cannot see site A.
    for (const who of [requesterA, managerB]) expect((await get(id, who)).statusCode).toBe(404);

    // An owner type without a view rule is readable by nobody.
    await t.db.updateTable('files').set({ owner_type: 'unknown' }).where('id', '=', id).execute();
    for (const who of [techA, admin]) expect((await get(id, who)).statusCode).toBe(404);

    // Archived files are gone for everyone.
    await t.db
      .updateTable('files')
      .set({ owner_type: 'work_order', archived_at: NOW })
      .where('id', '=', id)
      .execute();
    for (const who of [techA, admin]) expect((await get(id, who)).statusCode).toBe(404);
  });
});
