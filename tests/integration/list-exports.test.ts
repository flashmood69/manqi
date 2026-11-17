// List exports with context (DECISIONS B-10, B-74): work requests, the PM forecast, API keys and
// the PM compliance summary gain CSV/JSON; every JSON export says what it holds (`meta`), while
// list CSVs keep the header on line 1 so they can be imported again.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAsset,
  insertPmSchedule,
  insertPmTemplate,
  insertSite,
  insertWorkOrder,
  insertWorkRequest,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-20T09:00:00.000Z');

let t: TestApp;
let site: { id: string; code: string };
let other: { id: string; code: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW });
  site = await insertSite(t.db);
  other = await insertSite(t.db);
  admin = await signedIn(t.db, 'admin', [], { name: 'Ada Admin' });
  manager = await signedIn(t.db, 'manager', [site.id], { name: 'Mia Manager' });
  technician = await signedIn(t.db, 'technician', [site.id]);
  requester = await signedIn(t.db, 'requester', [site.id]);
});
afterAll(() => t.close());

function get(url: string, who: SignedIn | null) {
  return t.app.inject({ method: 'GET', url, headers: who ? who.headers : SAME_ORIGIN });
}

function lines(body: string): string[] {
  return body.replace(/^﻿/, '').split('\r\n');
}

describe('work requests', () => {
  beforeAll(async () => {
    await insertWorkRequest(t.db, { site_id: site.id, description: '=Leak, near pump' });
    await insertWorkRequest(t.db, { site_id: other.id });
  });

  test('staff export the requests of their sites; formulas are neutralized', async () => {
    const res = await get(`/api/v1/work-requests?site_id=${site.id}&format=csv`, technician);
    expect(res.statusCode).toBe(200);
    const rows = lines(res.body);
    expect(rows[0]).toBe(
      'number,site,status,created_at,source,requester,contact,asset,category,description,decided_at,reject_reason,work_order',
    );
    expect(rows).toHaveLength(3);
    expect(rows[1]).toContain(`,${site.code},new,`);
    expect(rows[1]).toContain(`"'=Leak, near pump"`);

    const json = (await get('/api/v1/work-requests?format=json', manager)).json();
    expect(json.items).toHaveLength(1);
    expect(json.meta).toEqual({
      title: 'Work requests',
      period: null,
      filters: {},
      generated_at: NOW.toISOString(),
      generated_by: 'Mia Manager',
    });
  });

  test('requesters see their requests but cannot export them', async () => {
    expect((await get('/api/v1/work-requests', requester)).statusCode).toBe(200);
    expect((await get('/api/v1/work-requests?format=csv', requester)).statusCode).toBe(403);
  });
});

describe('PM forecast', () => {
  test('the forecast of the user’s sites as CSV and JSON', async () => {
    const asset = await insertAsset(t.db, { site_id: site.id });
    const template = await insertPmTemplate(t.db, { name: 'Grease the bearings' });
    await insertPmSchedule(t.db, {
      site_id: site.id,
      asset_id: asset.id,
      template_id: template.id,
      next_due_on: '2026-11-25',
      anchor_on: '2026-11-25',
    });
    const res = await get(`/api/v1/pm-forecast?site_id=${site.id}&days=30&format=csv`, technician);
    expect(res.statusCode).toBe(200);
    const rows = lines(res.body);
    expect(rows[0]).toBe(
      'due_on,overdue,estimated,site,asset,asset_name,template,estimated_minutes,priority,assignee,work_order',
    );
    expect(rows[1]).toMatch(
      new RegExp(`^2026-11-25,false,false,${site.code},${asset.code},[^,]+,Grease the bearings,`),
    );
    const json = (
      await get(`/api/v1/pm-forecast?site_id=${site.id}&format=json`, technician)
    ).json();
    expect(json.meta.filters).toEqual({ site: site.code, days: '90' });
    expect(json.items.length).toBeGreaterThan(0);
    const foreign = await get(`/api/v1/pm-forecast?site_id=${other.id}&format=json`, technician);
    expect(foreign.json().items).toEqual([]);
    // Another site is not named in the file.
    expect(foreign.json().meta.filters.site_id).toBe(other.id);
    expect(foreign.body).not.toContain(other.code);
  });
});

describe('API keys', () => {
  test('admins export name, prefix and sites, never the key itself', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      headers: admin.headers,
      payload: { op_id: newId(), name: 'Line 3 gateway', site_ids: [site.id] },
    });
    expect(created.statusCode).toBe(201);
    const { secret, api_key } = created.json();
    const res = await get('/api/v1/api-keys?format=csv', admin);
    expect(res.statusCode).toBe(200);
    expect(lines(res.body)[0]).toBe(
      'name,prefix,sites,created_by,created_at,last_used_at,revoked_at',
    );
    expect(res.body).toContain(`Line 3 gateway,${api_key.prefix},${site.code},Ada Admin,`);
    expect(res.body).not.toContain(secret);
    const json = await get('/api/v1/api-keys?format=json', admin);
    expect(json.body).not.toContain(secret);
    expect((await get('/api/v1/api-keys?format=csv', manager)).statusCode).toBe(403);
  });
});

describe('PM compliance summary', () => {
  test('one row per site and the total, with the report context', async () => {
    await insertWorkOrder(t.db, { site_id: site.id, kind: 'preventive', due_on: '2026-11-01' });
    const period = `from=2026-11-01&to=2026-11-30&site_id=${site.id}`;
    const res = await get(`/api/v1/pm-compliance?${period}&format=csv`, manager);
    expect(res.statusCode).toBe(200);
    expect(lines(res.body)).toEqual([
      '# Report: PM compliance',
      '# Period: 2026-11-01 to 2026-11-30',
      `# Filters: site=${site.code}`,
      `# Generated: ${NOW.toISOString()} by Mia Manager`,
      '',
      'site,due,on_time,late,open,cancelled,rate',
      `${site.code},1,0,1,0,0,0`,
      'total,1,0,1,0,0,0',
      '',
    ]);
    const json = (await get(`/api/v1/pm-compliance?${period}&format=json`, manager)).json();
    expect(json.summary).toMatchObject({ grace_days: 3, totals: { due: 1, late: 1 } });
    expect((await get(`/api/v1/pm-compliance?${period}&format=csv`, technician)).statusCode).toBe(
      403,
    );
  });
});

describe('existing list exports', () => {
  test('JSON says what it holds; the CSV header stays on line 1 for re-import', async () => {
    await insertWorkOrder(t.db, { site_id: site.id, title: 'Exported work' });
    const json = (await get(`/api/v1/work-orders?site_id=${site.id}&format=json`, manager)).json();
    expect(json.meta).toMatchObject({
      title: 'Work orders',
      period: null,
      generated_by: 'Mia Manager',
    });
    expect(json.meta.filters).toMatchObject({ site: site.code });
    const csv = await get(`/api/v1/assets?site_id=${site.id}&format=csv`, manager);
    expect(lines(csv.body)[0]).toMatch(/^site,code,name,/);
  });
});
