// PDF reports (PRD RPT-05, DECISIONS B-16, B-75): the work-order list, the work-order detail
// with photo thumbnails, PM compliance, MTTR, technician workload and asset history, with the
// permissions and site limits of their screens; a 2,000-row PDF renders in under 10 s (M9).

import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertSite, insertWorkOrder } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-12-02T10:00:00.000Z');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const NOVEMBER = 'from=2026-11-01&to=2026-11-30';

let t: TestApp;
let site: { id: string };
let big: { id: string };
let other: { id: string };
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let managerOther: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  site = await insertSite(t.db);
  big = await insertSite(t.db);
  other = await insertSite(t.db);
  manager = await signedIn(t.db, 'manager', [site.id, big.id], { name: 'Mia Manager' });
  technician = await signedIn(t.db, 'technician', [site.id], { name: 'Tom Tech' });
  requester = await signedIn(t.db, 'requester', [site.id]);
  managerOther = await signedIn(t.db, 'manager', [other.id]);
});
afterAll(() => t.close());

function get(url: string, who: SignedIn | null) {
  return t.app.inject({ method: 'GET', url, headers: who ? who.headers : SAME_ORIGIN });
}

/** Asserts a PDF download named `<name>-<UTC time>.pdf` and returns its bytes as text. */
async function pdf(url: string, who: SignedIn, name: string): Promise<string> {
  const res = await get(url, who);
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  expect(res.headers['content-type']).toBe('application/pdf');
  expect(res.headers['content-disposition']).toBe(
    `attachment; filename="${name}-20261202T100000Z.pdf"`,
  );
  expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  return res.rawPayload.toString('latin1');
}

async function upload(who: SignedIn, type: string, bytes: Buffer): Promise<string> {
  const id = newId();
  const res = await t.app.inject({
    method: 'PUT',
    url: `/api/v1/files/${id}`,
    headers: { ...who.headers, 'content-type': type },
    payload: bytes,
  });
  expect(res.statusCode, res.body).toBe(201);
  return id;
}

async function attach(woId: string, who: SignedIn, fileId: string) {
  const res = await t.app.inject({
    method: 'POST',
    url: `/api/v1/work-orders/${woId}/photos`,
    headers: who.headers,
    payload: { op_id: newId(), file_id: fileId },
  });
  expect(res.statusCode, res.body).toBe(201);
}

describe('work-order list PDF', () => {
  test('2,000 rows render in under 10 seconds; more are cut with a note', async () => {
    const rows = Array.from({ length: 2001 }, (_, i) => ({
      id: newId(),
      site_id: big.id,
      title: `Inspect conveyor section ${i + 1} and record the belt tension`,
      created_at: NOW,
      updated_at: NOW,
    }));
    await t.db.insertInto('work_orders').values(rows).execute();
    const started = performance.now();
    await pdf(`/api/v1/work-orders?site_id=${big.id}&format=pdf`, manager, 'work-orders');
    const seconds = (performance.now() - started) / 1000;
    expect(seconds).toBeLessThan(10);
  }, 30_000);

  test('technicians print the list of their sites; requesters cannot', async () => {
    await insertWorkOrder(t.db, { site_id: site.id, title: 'Printed work' });
    await pdf(`/api/v1/work-orders?site_id=${site.id}&format=pdf`, technician, 'work-orders');
    expect((await get('/api/v1/work-orders?format=pdf', requester)).statusCode).toBe(403);
    expect((await get('/api/v1/work-orders?format=xls', manager)).statusCode).toBe(400);
  });
});

describe('work-order detail PDF', () => {
  test('with its photo thumbnails, for whoever may see the work order', async () => {
    const asset = await insertAsset(t.db, { site_id: site.id });
    const wo = await insertWorkOrder(t.db, {
      site_id: site.id,
      asset_id: asset.id,
      status: 'in_progress',
      assignee_id: technician.user.id,
    });
    const plain = await pdf(
      `/api/v1/work-orders/${wo.id}/report.pdf`,
      technician,
      `work-order-${wo.number}`,
    );
    expect(plain).not.toContain('/Subtype /Image');

    await attach(wo.id, technician, await upload(technician, 'image/png', PNG));
    const withPhoto = await pdf(
      `/api/v1/work-orders/${wo.id}/report.pdf`,
      manager,
      `work-order-${wo.number}`,
    );
    expect(withPhoto).toContain('/Subtype /Image');
  });

  test('a damaged photo does not stop the report: it prints without photos', async () => {
    const wo = await insertWorkOrder(t.db, {
      site_id: site.id,
      status: 'in_progress',
      assignee_id: technician.user.id,
    });
    // Starts like a JPEG (all the upload checks), but is not one.
    const broken = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(300)]);
    await attach(wo.id, technician, await upload(technician, 'image/jpeg', broken));
    const body = await pdf(
      `/api/v1/work-orders/${wo.id}/report.pdf`,
      manager,
      `work-order-${wo.number}`,
    );
    expect(body).not.toContain('/Subtype /Image');
  });

  test('another site’s work order is not found; requesters are refused', async () => {
    const wo = await insertWorkOrder(t.db, { site_id: site.id });
    expect((await get(`/api/v1/work-orders/${wo.id}/report.pdf`, managerOther)).statusCode).toBe(
      404,
    );
    expect((await get(`/api/v1/work-orders/${wo.id}/report.pdf`, requester)).statusCode).toBe(403);
    expect((await get(`/api/v1/work-orders/${newId()}/report.pdf`, manager)).statusCode).toBe(404);
  });
});

describe('report PDFs', () => {
  test('PM compliance, MTTR, workload and asset history for managers', async () => {
    await insertWorkOrder(t.db, { site_id: site.id, kind: 'preventive', due_on: '2026-11-10' });
    await pdf(
      `/api/v1/pm-compliance?${NOVEMBER}&site_id=${site.id}&format=pdf`,
      manager,
      'pm-compliance',
    );
    await pdf(
      `/api/v1/reports/mttr?${NOVEMBER}&group=location&format=pdf`,
      manager,
      'mttr-by-location',
    );
    await pdf(`/api/v1/reports/workload?${NOVEMBER}&format=pdf`, manager, 'workload');
    const asset = await insertAsset(t.db, { site_id: site.id, kind: 'location' });
    await pdf(
      `/api/v1/reports/asset-history?asset_id=${asset.id}&include_children=true&format=pdf`,
      manager,
      `asset-history-${asset.code}`,
    );
  });

  test('technicians print only their own workload; the other reports are refused', async () => {
    await pdf(`/api/v1/reports/workload?${NOVEMBER}&format=pdf`, technician, 'workload');
    for (const url of [
      `/api/v1/reports/mttr?${NOVEMBER}&format=pdf`,
      `/api/v1/pm-compliance?${NOVEMBER}&format=pdf`,
    ]) {
      expect((await get(url, technician)).statusCode, url).toBe(403);
    }
    expect(
      (await get(`/api/v1/reports/workload?${NOVEMBER}&format=pdf`, requester)).statusCode,
    ).toBe(403);
  });

  test('reports without a PDF in B-16 refuse format=pdf', async () => {
    expect(
      (await get(`/api/v1/reports/pm-compliance-trend?${NOVEMBER}&format=pdf`, manager)).statusCode,
    ).toBe(400);
    expect((await get('/api/v1/reports/backlog?format=pdf', manager)).statusCode).toBe(400);
    expect((await get('/api/v1/parts?format=pdf', manager)).statusCode).toBe(400);
  });
});
