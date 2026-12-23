// The access net over the whole API (M2: "every route × role × foreign-site denial; revoked /
// expired session rejected"). ACCESS lists every /api route with the roles allowed to call it,
// following PRD §13 and DECISIONS B-19, A-24, B-24. A route missing from ACCESS (or listed but
// gone) fails the first test: every new route must be classified here.

import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import type { UserRole } from '../../src/shared/domain/permissions.ts';
import { newId } from '../../src/shared/ids.ts';
import {
  insertAlert,
  insertAsset,
  insertAuditEvent,
  insertFile,
  insertLookup,
  insertPart,
  insertPartStock,
  insertPmSchedule,
  insertPmTemplate,
  insertSensor,
  insertSession,
  insertSite,
  insertStockMovement,
  insertUser,
} from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');

type Access = 'public' | readonly UserRole[];
const ALL: readonly UserRole[] = ['admin', 'manager', 'technician', 'requester'];
const ADMIN: readonly UserRole[] = ['admin'];
const ADMIN_MANAGER: readonly UserRole[] = ['admin', 'manager'];
const STAFF: readonly UserRole[] = ['admin', 'manager', 'technician'];

/** Who may call each API route. Public routes work without a session. */
const ACCESS: Record<string, Access> = {
  // Own session and account (no authorize(): login, logout and setup are public by design).
  'POST /api/v1/auth/login': 'public',
  'POST /api/v1/auth/logout': 'public',
  'GET /api/v1/auth/me': ALL,
  'POST /api/v1/auth/password': ALL,
  'PUT /api/v1/auth/locale': ALL,
  'GET /api/v1/setup': 'public',
  'POST /api/v1/setup': 'public',
  // OIDC single sign-on (B-103): the browser's sign-in is public; its settings are Admin only.
  'GET /api/v1/auth/oidc': 'public',
  'GET /api/v1/auth/oidc/start': 'public',
  'GET /api/v1/auth/oidc/callback': 'public',
  'GET /api/v1/sso/settings': ADMIN,
  'PUT /api/v1/sso/settings': ADMIN,
  'POST /api/v1/sso/test': ADMIN,
  // The matrix settings of PRD §13 (B-110): Admin only; everyone gets them with /auth/me.
  'GET /api/v1/settings/permissions': ADMIN,
  'PUT /api/v1/settings/permissions': ADMIN,
  // Sites: everyone reads their own sites; only admins change them (§13 row 1).
  'GET /api/v1/sites': ALL,
  'POST /api/v1/sites': ADMIN,
  'PATCH /api/v1/sites/:id': ADMIN,
  'POST /api/v1/sites/:id/archive': ADMIN,
  'POST /api/v1/sites/:id/restore': ADMIN,
  'POST /api/v1/sites/import': ADMIN,
  // Lookups: everyone reads (pickers); admins and managers change them (§13 row 2, A-24).
  'GET /api/v1/lookups': ALL,
  'POST /api/v1/lookups': ADMIN_MANAGER,
  'PATCH /api/v1/lookups/:id': ADMIN_MANAGER,
  'POST /api/v1/lookups/:id/archive': ADMIN_MANAGER,
  'POST /api/v1/lookups/:id/restore': ADMIN_MANAGER,
  // Asset types: everyone reads (asset forms, request category preselection); admins and
  // managers change them (§13 row 2, B-32).
  'GET /api/v1/asset-types': ALL,
  'GET /api/v1/asset-types/:id': ALL,
  'POST /api/v1/asset-types': ADMIN_MANAGER,
  'PATCH /api/v1/asset-types/:id': ADMIN_MANAGER,
  'POST /api/v1/asset-types/:id/archive': ADMIN_MANAGER,
  'POST /api/v1/asset-types/:id/restore': ADMIN_MANAGER,
  // PM templates: global; staff read, admins and managers change them (§13 PM row, B-56).
  'GET /api/v1/pm-templates': STAFF,
  'GET /api/v1/pm-templates/:id': STAFF,
  'POST /api/v1/pm-templates': ADMIN_MANAGER,
  'PATCH /api/v1/pm-templates/:id': ADMIN_MANAGER,
  'POST /api/v1/pm-templates/:id/archive': ADMIN_MANAGER,
  'POST /api/v1/pm-templates/:id/restore': ADMIN_MANAGER,
  // PM schedules and forecast: staff of the site read, its admins and managers change (§13 PM
  // row, B-59).
  'GET /api/v1/pm-schedules': STAFF,
  'GET /api/v1/pm-schedules/:id': STAFF,
  'POST /api/v1/pm-schedules': ADMIN_MANAGER,
  'PATCH /api/v1/pm-schedules/:id': ADMIN_MANAGER,
  'POST /api/v1/pm-schedules/:id/archive': ADMIN_MANAGER,
  'POST /api/v1/pm-schedules/:id/restore': ADMIN_MANAGER,
  'GET /api/v1/pm-forecast': STAFF,
  // PM compliance is a report: admins and managers of the site (§13 reports row, B-60).
  // Operations dashboard: staff of the site; technicians get the site dashboard (§13, B-72).
  'GET /api/v1/dashboard': STAFF,
  // Reports: admins and managers of the site; technicians only their own workload (§13, B-73).
  'GET /api/v1/reports/pm-compliance-trend': ADMIN_MANAGER,
  'GET /api/v1/reports/mttr': ADMIN_MANAGER,
  'GET /api/v1/reports/workload': STAFF,
  'GET /api/v1/reports/backlog': ADMIN_MANAGER,
  'GET /api/v1/reports/asset-history': ADMIN_MANAGER,
  'GET /api/v1/pm-compliance': ADMIN_MANAGER,
  'GET /api/v1/pm-compliance/work-orders': ADMIN_MANAGER,
  // Assets: everyone reads within their sites (requesters code and name only); admins and
  // managers of the site change them (§13 rows 3–4, B-33).
  'GET /api/v1/assets': ALL,
  'GET /api/v1/assets/:id': ALL,
  // Maintenance history: staff of the site (§13 "view assets and history", B-54).
  'GET /api/v1/assets/:id/history': STAFF,
  // Scanned labels: every role, resolved per site (B-29). Labels: admins and managers (§13).
  'GET /api/v1/assets/resolve': ALL,
  'GET /api/v1/assets/:id/qr.svg': ADMIN_MANAGER,
  'GET /api/v1/assets/labels.pdf': ADMIN_MANAGER,
  // CSV import: admins any site, managers rows of their own sites (B-37).
  'POST /api/v1/assets/import': ADMIN_MANAGER,
  'POST /api/v1/assets': ADMIN_MANAGER,
  'PATCH /api/v1/assets/:id': ADMIN_MANAGER,
  'POST /api/v1/assets/:id/archive': ADMIN_MANAGER,
  'POST /api/v1/assets/:id/restore': ADMIN_MANAGER,
  'POST /api/v1/assets/:id/status': ADMIN_MANAGER,
  // Parts: the catalog is global; staff read it, admins and managers change it. Stock and
  // asset links belong to a site: its staff read them, its admins and managers change them
  // (§13 "Parts catalog, receive, adjust stock", B-62).
  'GET /api/v1/parts': STAFF,
  'GET /api/v1/parts/:id': STAFF,
  'POST /api/v1/parts': ADMIN_MANAGER,
  'PATCH /api/v1/parts/:id': ADMIN_MANAGER,
  'POST /api/v1/parts/:id/archive': ADMIN_MANAGER,
  'POST /api/v1/parts/:id/restore': ADMIN_MANAGER,
  'PUT /api/v1/parts/:id/stock/:site_id': ADMIN_MANAGER,
  'GET /api/v1/assets/:id/parts': STAFF,
  'PUT /api/v1/assets/:id/parts/:part_id': ADMIN_MANAGER,
  // Stock movements (B-63): staff of the site read the ledger; its admins and managers receive
  // and adjust; consuming and returning on a work order is execution, like labor.
  'GET /api/v1/parts/:id/movements': STAFF,
  // Low stock of the user's sites (B-64).
  'GET /api/v1/parts/low-stock': STAFF,
  // CSV import (B-65): the catalog by Admins and Managers; stock rows of the sites they manage.
  'POST /api/v1/parts/import': ADMIN_MANAGER,
  'GET /api/v1/parts/stock': STAFF,
  'POST /api/v1/parts/stock/import': ADMIN_MANAGER,
  // Sensors (§13 "Sensors and rules", B-89): staff of the site read, its admins and managers
  // change and import.
  'GET /api/v1/sensors': STAFF,
  'POST /api/v1/sensors/import': ADMIN_MANAGER,
  'PATCH /api/v1/sensors/:id': ADMIN_MANAGER,
  'POST /api/v1/sensors/:id/archive': ADMIN_MANAGER,
  'POST /api/v1/sensors/:id/restore': ADMIN_MANAGER,
  'GET /api/v1/assets/:id/sensors': STAFF,
  'GET /api/v1/sensors/:id/readings': STAFF,
  // Meter readings by hand: staff of the site (B-99).
  'POST /api/v1/sensors/:id/readings': STAFF,
  'POST /api/v1/assets/:id/sensors': ADMIN_MANAGER,
  // Rules on sensors (B-97): the same roles as sensors (PRD §13 "Sensors and rules").
  'GET /api/v1/assets/:id/rules': STAFF,
  'POST /api/v1/sensors/:id/rules': ADMIN_MANAGER,
  'PATCH /api/v1/rules/:id': ADMIN_MANAGER,
  'POST /api/v1/rules/:id/archive': ADMIN_MANAGER,
  'POST /api/v1/rules/:id/restore': ADMIN_MANAGER,
  // The alert log: staff of the site read and acknowledge alerts (§13, B-98).
  'GET /api/v1/alerts': STAFF,
  'POST /api/v1/alerts/:id/acknowledge': STAFF,
  'POST /api/v1/parts/:id/movements': ADMIN_MANAGER,
  'GET /api/v1/work-orders/:id/parts': STAFF,
  'POST /api/v1/work-orders/:id/parts': STAFF,
  // Users and API keys: admins only (§13 row 1).
  'GET /api/v1/users': ADMIN,
  'GET /api/v1/users/:id': ADMIN,
  'POST /api/v1/users': ADMIN,
  'PATCH /api/v1/users/:id': ADMIN,
  'POST /api/v1/users/:id/disable': ADMIN,
  'POST /api/v1/users/:id/enable': ADMIN,
  'POST /api/v1/users/:id/temporary-password': ADMIN,
  'POST /api/v1/users/:id/sso-unlink': ADMIN,
  'POST /api/v1/users/import': ADMIN,
  'GET /api/v1/api-keys': ADMIN,
  'POST /api/v1/api-keys': ADMIN,
  'POST /api/v1/api-keys/:id/revoke': ADMIN,
  'GET /api/v1/api-keys/:id/ingest-report': ADMIN,
  // The System page (M14, B-100): status, backup settings and Back up now are Admin only.
  'GET /api/v1/system/status': ADMIN,
  'GET /api/v1/backups': ADMIN,
  'PUT /api/v1/backups/settings': ADMIN,
  'POST /api/v1/backups/run': ADMIN,
  // Sensor ingestion (B-90): devices with an API key, never a session. Signed out it answers
  // 401 without a key; any signed-in user gets 403 (contracts/iot.md §2.3).
  'POST /api/v1/ingest': [],
  // Work orders: staff read and create (technicians corrective only, unplanned); admins and
  // managers of the site edit, assign and plan (§13 rows "Create" and "Assign, prioritize").
  'GET /api/v1/work-orders': STAFF,
  // Assignment choices: who plans the site's work (B-03, B-46).
  'GET /api/v1/work-orders/assignees': ADMIN_MANAGER,
  'GET /api/v1/work-orders/:id': STAFF,
  // The work order as a PDF (B-16, B-75): whoever may see it.
  'GET /api/v1/work-orders/:id/report.pdf': STAFF,
  'POST /api/v1/work-orders': STAFF,
  'PATCH /api/v1/work-orders/:id': ADMIN_MANAGER,
  // Transitions: staff; which one each role may do on which WO is per B-02 (service).
  'POST /api/v1/work-orders/:id/transition': STAFF,
  // Checklist steps: staff read, admins and managers define them; notes: execution (B-42).
  'GET /api/v1/work-orders/:id/checklist': STAFF,
  'POST /api/v1/work-orders/:id/checklist': ADMIN_MANAGER,
  'POST /api/v1/work-orders/:id/checklist/order': ADMIN_MANAGER,
  'PATCH /api/v1/work-orders/:id/checklist/:item_id': ADMIN_MANAGER,
  'GET /api/v1/work-orders/:id/events': STAFF,
  'GET /api/v1/work-orders/:id/alerts': STAFF,
  'POST /api/v1/work-orders/:id/notes': STAFF,
  // Photos: execution, like notes; the file must be the user's own upload (B-49).
  'POST /api/v1/work-orders/:id/photos': STAFF,
  // Labor and checklist results: execution (B-50).
  'POST /api/v1/work-orders/:id/labor': STAFF,
  'POST /api/v1/work-orders/:id/checklist/:item_id/result': STAFF,
  // Work requests: everyone submits and reads (requesters their own); admins and managers of
  // the site review them (§13 rows "Submit" and "Convert / reject / recategorize", B-43).
  'GET /api/v1/work-requests': ALL,
  'GET /api/v1/work-requests/defaults': ALL,
  'GET /api/v1/work-requests/:id': ALL,
  'POST /api/v1/work-requests': ALL,
  'PATCH /api/v1/work-requests/:id': ADMIN_MANAGER,
  'POST /api/v1/work-requests/:id/convert': ADMIN_MANAGER,
  'POST /api/v1/work-requests/:id/reject': ADMIN_MANAGER,
  // Request routing: admins and managers of the site (§13 "Request routing", B-44).
  'GET /api/v1/sites/:id/request-routes': ADMIN_MANAGER,
  'PUT /api/v1/sites/:id/request-routes/:category_id': ADMIN_MANAGER,
  // Request portal: no session needed (B-05, B-27, B-28); rate limited per address.
  'GET /api/v1/public/form': 'public',
  'GET /api/v1/public/labels/:code': 'public',
  'POST /api/v1/public/assets/search': 'public',
  'POST /api/v1/public/requests': 'public',
  'GET /api/v1/public/requests/:token': 'public',
  // Audit log: admins all, managers their own sites (§13 last row, B-24).
  'GET /api/v1/audit-events': ADMIN_MANAGER,
  // Files: every role uploads; downloads are checked per file (uploader, or the viewers of
  // the record it is attached to; B-47). Upload audit: tests/integration/files.test.ts.
  'PUT /api/v1/files/:id': ALL,
  'GET /api/v1/files/:id': ALL,
  // Real-time invalidation stream: every role; each event is filtered by the view permission
  // of its record (B-66, tests/integration/live-events.test.ts).
  'GET /api/v1/events': ALL,
  // Notifications: every role reads and marks its own (B-67).
  'GET /api/v1/notifications': ALL,
  'POST /api/v1/notifications/:id/read': ALL,
  'POST /api/v1/notifications/read-all': ALL,
  // Web Push for oneself (B-68): every role.
  'GET /api/v1/push': ALL,
  'PUT /api/v1/push/subscription': ALL,
  'POST /api/v1/push/unsubscribe': ALL,
  'PUT /api/v1/push/mutes': ALL,
  // Offline sync (B-81): those who execute work; each pushed op is checked by its service.
  'GET /api/v1/sync/pull': STAFF,
  'POST /api/v1/sync/push': STAFF,
};

/** Routes that answer with a stream that never ends: read only until the status is known. */
const STREAMS = new Set(['GET /api/v1/events']);

/** Calls a temporary-password user may still make (B-21). */
const ALLOWED_WITH_TEMPORARY_PASSWORD = new Set([
  'GET /api/v1/auth/me',
  'POST /api/v1/auth/logout',
  'POST /api/v1/auth/password',
]);

const routes: string[] = [];
let t: TestApp;
let siteA: { id: string };
let siteB: { id: string };
const as: Partial<Record<UserRole, SignedIn>> = {};

let backupDir: string;

beforeAll(async () => {
  backupDir = await mkdtemp(path.join(os.tmpdir(), 'manqi-access-backups-'));
  t = await createTestApp({
    now: () => NOW,
    // Back up now is called here: no free space, so each run is skipped at once.
    backup: { backupDir, pgDump: { file: 'pg_dump', args: [] }, freeBytes: async () => 0 },
    onRoute: (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const method of methods) {
        if (method !== 'HEAD' && route.url.startsWith('/api/'))
          routes.push(`${method} ${route.url}`);
      }
    },
  });
  siteA = await insertSite(t.db, { code: 'ALPHA' });
  siteB = await insertSite(t.db, { code: 'BRAVO' });
  as.admin = await signedIn(t.db, 'admin', [], { name: 'Ada Admin' });
  for (const role of ['manager', 'technician', 'requester'] as const) {
    as[role] = await signedIn(t.db, role, [siteA.id]);
  }
});
afterAll(async () => {
  await t.close();
  await rm(backupDir, { recursive: true, force: true });
});

type Called = { statusCode: number; body: string; json: () => { error: { code: string } } };

/** A stream route: a 200 stream is closed at once; an error answer is read in full. */
async function callStream(url: string, headers: Record<string, string>): Promise<Called> {
  const res = await t.app.inject({ method: 'GET', url, headers, payloadAsStream: true });
  const stream = res.stream();
  let body = '';
  if (res.statusCode === 200) stream.destroy();
  else for await (const chunk of stream) body += chunk;
  return { statusCode: res.statusCode, body, json: () => JSON.parse(body) };
}

/** A request for `key` ("METHOD /path/:id"), with a fresh id and an empty JSON body. */
function call(key: string, headers: Record<string, string>): Promise<Called> {
  const [method, path] = key.split(' ') as [string, string];
  const url = path.replace(':id', newId());
  if (STREAMS.has(key)) return callStream(url, headers);
  return t.app.inject({
    method: method as 'GET' | 'POST' | 'PATCH' | 'PUT',
    url,
    headers,
    ...(method === 'GET' ? {} : { payload: {} }),
  });
}

function protectedRoutes(): string[] {
  return Object.keys(ACCESS).filter((key) => ACCESS[key] !== 'public');
}

describe('the route table', () => {
  test('lists exactly the routes the app has', () => {
    expect([...routes].sort()).toEqual(Object.keys(ACCESS).sort());
  });
});

describe('what answers without a session (B-27)', () => {
  // Signing in and first-run setup must work signed out; everything else a reporter without an
  // account needs is under /api/v1/public/, the one prefix a reverse proxy publishes.
  const SIGN_IN = [
    'POST /api/v1/auth/login',
    'POST /api/v1/auth/logout',
    'GET /api/v1/setup',
    'POST /api/v1/setup',
    'GET /api/v1/auth/oidc',
    'GET /api/v1/auth/oidc/start',
    'GET /api/v1/auth/oidc/callback',
  ];

  test('only the portal prefix and sign-in routes are public', () => {
    const open = Object.keys(ACCESS).filter((key) => ACCESS[key] === 'public');
    const outsidePortal = open.filter((key) => !key.split(' ')[1]?.startsWith('/api/v1/public/'));
    expect(outsidePortal.sort()).toEqual([...SIGN_IN].sort());
    // And every route under the prefix is public.
    for (const key of Object.keys(ACCESS)) {
      if (key.split(' ')[1]?.startsWith('/api/v1/public/')) expect(ACCESS[key], key).toBe('public');
    }
  });
});

describe('route × role', () => {
  test('signed out: protected routes 401, public routes reachable', async () => {
    for (const [key, access] of Object.entries(ACCESS)) {
      const res = await call(key, SAME_ORIGIN);
      if (access === 'public') expect([401, 403], key).not.toContain(res.statusCode);
      else expect(res.statusCode, key).toBe(401);
    }
  });

  for (const role of ALL) {
    test(`${role}: allowed routes pass authorization, all others 403`, async () => {
      const who = as[role] as SignedIn;
      for (const [key, access] of Object.entries(ACCESS)) {
        if (access === 'public') continue;
        const res = await call(key, who.headers);
        if (access.includes(role)) {
          expect([401, 403], `${role} ${key}: ${res.body}`).not.toContain(res.statusCode);
        } else {
          expect(res.statusCode, `${role} ${key}`).toBe(403);
          expect(res.json().error.code).toBe('FORBIDDEN');
        }
      }
    });
  }
});

describe('foreign sites (IAM-02)', () => {
  let ofB: Record<'manager' | 'technician' | 'requester', SignedIn>;
  let noSites: SignedIn;

  beforeAll(async () => {
    ofB = {
      manager: await signedIn(t.db, 'manager', [siteB.id]),
      technician: await signedIn(t.db, 'technician', [siteB.id]),
      requester: await signedIn(t.db, 'requester', [siteB.id]),
    };
    noSites = await signedIn(t.db, 'manager', []);
    for (const site of [siteA, siteB]) {
      await insertAuditEvent(t.db, {
        actor_type: 'system',
        action: 'site.update',
        entity_type: 'site',
        entity_id: site.id,
        site_id: site.id,
      });
    }
  });

  async function body(url: string, who: SignedIn): Promise<string> {
    const res = await t.app.inject({ method: 'GET', url, headers: who.headers });
    expect(res.statusCode, url).toBe(200);
    return res.body;
  }

  test('site lists and their exports never show another site', async () => {
    const urls = [
      '/api/v1/sites',
      '/api/v1/sites?include_archived=true',
      '/api/v1/sites?format=csv',
      '/api/v1/sites?format=json',
    ];
    for (const who of Object.values(ofB)) {
      for (const url of urls) {
        const text = await body(url, who);
        expect(text, `${who.user.role} ${url}`).toContain('BRAVO');
        expect(text, `${who.user.role} ${url}`).not.toContain('ALPHA');
        expect(text).not.toContain(siteA.id);
      }
    }
    for (const url of urls) {
      const text = await body(url, as.admin as SignedIn);
      expect(text).toContain('ALPHA');
      expect(text).toContain('BRAVO');
      expect(await body(url, noSites)).not.toMatch(/ALPHA|BRAVO/);
    }
  });

  test('asset lists and records never show another site', async () => {
    const hallA = await insertAsset(t.db, {
      site_id: siteA.id,
      code: 'ALPHA-HALL',
      kind: 'location',
    });
    await insertAsset(t.db, { site_id: siteB.id, code: 'BRAVO-HALL', kind: 'location' });
    const urls = [
      '/api/v1/assets',
      `/api/v1/assets?site_id=${siteA.id}`,
      '/api/v1/assets?include_archived=true',
    ];
    for (const who of Object.values(ofB)) {
      for (const url of urls) {
        expect(await body(url, who), `${who.user.role} ${url}`).not.toContain('ALPHA-HALL');
      }
      expect(await body('/api/v1/assets', who)).toContain('BRAVO-HALL');
      const one = await t.app.inject({
        method: 'GET',
        url: `/api/v1/assets/${hallA.id}`,
        headers: who.headers,
      });
      expect(one.statusCode, who.user.role).toBe(404);
    }
    expect(await body('/api/v1/assets', noSites)).not.toMatch(/ALPHA-HALL|BRAVO-HALL/);
    const all = await body('/api/v1/assets', as.admin as SignedIn);
    expect(all).toContain('ALPHA-HALL');
    expect(all).toContain('BRAVO-HALL');
  });

  test('parts show only the stock and asset links of the user’s sites', async () => {
    const unit = await insertLookup(t.db, { category: 'unit' });
    const part = await insertPart(t.db, { unit_id: unit.id, code: 'ACCESS-PART' });
    const assetA = await insertAsset(t.db, { site_id: siteA.id, code: 'ALPHA-PARTS-ASSET' });
    const assetB = await insertAsset(t.db, { site_id: siteB.id, code: 'BRAVO-PARTS-ASSET' });
    await insertPartStock(t.db, { part_id: part.id, site_id: siteA.id, on_hand: 1 });
    await insertPartStock(t.db, { part_id: part.id, site_id: siteB.id, on_hand: 2 });
    for (const asset of [assetA, assetB]) {
      await t.db
        .insertInto('asset_parts')
        .values({ asset_id: asset.id, part_id: part.id })
        .execute();
    }
    const urls = [
      '/api/v1/parts?q=access-part',
      `/api/v1/parts?q=access-part&site_id=${siteA.id}`,
      `/api/v1/parts/${part.id}`,
    ];
    for (const who of [ofB.manager, ofB.technician]) {
      for (const url of urls) {
        const text = await body(url, who);
        expect(text, `${who.user.role} ${url}`).not.toContain(siteA.id);
        expect(text, `${who.user.role} ${url}`).not.toContain('ALPHA-PARTS-ASSET');
      }
      expect(await body(`/api/v1/parts/${part.id}`, who)).toContain('BRAVO-PARTS-ASSET');
      const foreign = await t.app.inject({
        method: 'GET',
        url: `/api/v1/assets/${assetA.id}/parts`,
        headers: who.headers,
      });
      expect(foreign.statusCode, who.user.role).toBe(404);
    }
    const none = await body(`/api/v1/parts/${part.id}`, noSites);
    expect(none).not.toMatch(/PARTS-ASSET/);
    expect(JSON.parse(none).stock).toEqual([]);

    // The ledger and a WO's parts follow the same sites (B-63).
    const user = await insertUser(t.db, { role: 'admin' });
    await insertStockMovement(t.db, { part_id: part.id, site_id: siteA.id, user_id: user.id });
    for (const who of [ofB.manager, ofB.technician]) {
      const ledger = await body(`/api/v1/parts/${part.id}/movements`, who);
      expect(ledger, who.user.role).not.toContain(siteA.id);
      const filtered = await body(`/api/v1/parts/${part.id}/movements?site_id=${siteA.id}`, who);
      expect(JSON.parse(filtered).total, who.user.role).toBe(0);
    }
  });

  test('PM schedules, their export and the forecast never show another site', async () => {
    const template = await insertPmTemplate(t.db, { name: 'Isolation check' });
    const assetA = await insertAsset(t.db, { site_id: siteA.id, code: 'ALPHA-PUMP' });
    const assetB = await insertAsset(t.db, { site_id: siteB.id, code: 'BRAVO-PUMP' });
    const scheduleA = await insertPmSchedule(t.db, {
      site_id: siteA.id,
      asset_id: assetA.id,
      template_id: template.id,
    });
    await insertPmSchedule(t.db, {
      site_id: siteB.id,
      asset_id: assetB.id,
      template_id: template.id,
    });
    const urls = [
      '/api/v1/pm-schedules',
      `/api/v1/pm-schedules?site_id=${siteA.id}`,
      `/api/v1/pm-schedules?asset_id=${assetA.id}`,
      '/api/v1/pm-schedules?include_archived=true',
      '/api/v1/pm-schedules?format=csv',
      '/api/v1/pm-schedules?format=json',
      '/api/v1/pm-forecast',
      `/api/v1/pm-forecast?site_id=${siteA.id}`,
    ];
    for (const who of [ofB.manager, ofB.technician]) {
      for (const url of urls) {
        expect(await body(url, who), `${who.user.role} ${url}`).not.toContain('ALPHA-PUMP');
      }
      expect(await body('/api/v1/pm-schedules', who)).toContain('BRAVO-PUMP');
      expect(await body('/api/v1/pm-forecast', who)).toContain('BRAVO-PUMP');
      const one = await t.app.inject({
        method: 'GET',
        url: `/api/v1/pm-schedules/${scheduleA.id}`,
        headers: who.headers,
      });
      expect(one.statusCode, who.user.role).toBe(404);
    }
    for (const url of ['/api/v1/pm-schedules', '/api/v1/pm-forecast']) {
      expect(await body(url, noSites)).not.toMatch(/ALPHA-PUMP|BRAVO-PUMP/);
      const all = await body(url, as.admin as SignedIn);
      expect(all).toContain('ALPHA-PUMP');
      expect(all).toContain('BRAVO-PUMP');
    }
  });

  test('the audit log and its exports never show another site', async () => {
    const urls = [
      '/api/v1/audit-events',
      `/api/v1/audit-events?site_id=${siteA.id}`,
      `/api/v1/audit-events?entity_type=site&entity_id=${siteA.id}`,
      '/api/v1/audit-events?format=csv',
      '/api/v1/audit-events?format=json',
    ];
    for (const url of urls) {
      const text = await body(url, ofB.manager);
      expect(text, url).not.toContain(siteA.id);
      expect(await body(url, noSites)).not.toContain(siteA.id);
      expect(await body(url, as.admin as SignedIn)).toContain(siteA.id);
    }
    expect((await body('/api/v1/audit-events', ofB.manager)).includes(siteB.id)).toBe(true);
  });
});

describe('sessions', () => {
  function cookieFor(token: string) {
    return { ...SAME_ORIGIN, cookie: `manqi_session=${token}` };
  }

  async function sessionFor(
    userId: string,
    overrides: { expires_at?: Date; created_at?: Date } = {},
  ) {
    const token = randomBytes(32).toString('base64url');
    await insertSession(t.db, {
      user_id: userId,
      token_hash: createHash('sha256').update(token).digest('hex'),
      ...overrides,
    });
    return token;
  }

  test('revoked, expired, disabled-user and unknown sessions are rejected on every protected route', async () => {
    const revokedUser = await insertUser(t.db, { role: 'admin' });
    const revoked = await sessionFor(revokedUser.id);
    await t.db.deleteFrom('sessions').where('user_id', '=', revokedUser.id).execute();

    const expiredUser = await insertUser(t.db, { role: 'admin' });
    const expired = await sessionFor(expiredUser.id, {
      created_at: new Date(NOW.getTime() - 15 * 24 * 3600_000),
      expires_at: NOW,
    });

    const disabledUser = await insertUser(t.db, { role: 'admin' });
    const disabled = await sessionFor(disabledUser.id);
    await t.db
      .updateTable('users')
      .set({ disabled_at: NOW })
      .where('id', '=', disabledUser.id)
      .execute();

    const tokens = {
      revoked,
      expired,
      disabled,
      unknown: randomBytes(32).toString('base64url'),
    };
    // Device-only routes (no role at all) refuse any session cookie with 403 before looking at
    // it (contracts/iot.md §2.3; ingest.test.ts).
    const sessionRoutes = protectedRoutes().filter((key) => (ACCESS[key] as UserRole[]).length > 0);
    for (const [kind, token] of Object.entries(tokens)) {
      for (const key of sessionRoutes) {
        const res = await call(key, cookieFor(token));
        expect(res.statusCode, `${kind} ${key}`).toBe(401);
        expect(res.json().error.code).toBe('UNAUTHENTICATED');
      }
    }
  });

  test('a temporary password allows only me, logout and password (B-21)', async () => {
    const user = await insertUser(t.db, { role: 'admin', is_password_temporary: true });
    const token = await sessionFor(user.id);
    for (const key of protectedRoutes()) {
      const res = await call(key, cookieFor(token));
      if (ALLOWED_WITH_TEMPORARY_PASSWORD.has(key)) {
        expect([401, 403], key).not.toContain(res.statusCode);
      } else {
        expect(res.statusCode, key).toBe(403);
        expect(res.json().error.code).toBe('PASSWORD_CHANGE_REQUIRED');
      }
    }
  });
});

/**
 * Mutating routes whose audit events are checked in another test file, with the reason. Every
 * other mutating route must go through `expectAudited` below (M5 audit coverage review).
 */
const AUDITED_ELSEWHERE: Record<string, string> = {
  'PUT /api/v1/auth/locale': 'auth.test.ts: user.locale_change by the user',
  'POST /api/v1/setup': 'setup.test.ts: user.create by the system (via setup) on an empty database',
  'POST /api/v1/public/requests':
    'portal.test.ts: work_request.create by the system (via label/form)',
  // Not a change: a search that answers with codes and names (B-45).
  'POST /api/v1/public/assets/search': 'reads only',
  // Personal read state, not a business change (B-67): notifications.test.ts checks that
  // these write no audit event.
  'POST /api/v1/notifications/:id/read': 'no audit: personal read state',
  'POST /api/v1/notifications/read-all': 'no audit: personal read state',
  // Personal push preferences, not business changes (B-68): push.test.ts checks that these
  // write no audit event.
  'PUT /api/v1/push/subscription': 'no audit: personal push preference',
  'POST /api/v1/push/unsubscribe': 'no audit: personal push preference',
  'PUT /api/v1/push/mutes': 'no audit: personal push preference',
  // Each op runs the service of its online route, which audits; sync.test.ts checks the events.
  'POST /api/v1/sync/push': 'sync.test.ts: the audit event of each op’s own service',
  // Measurements, not business changes (B-66, contracts/iot.md §6): ingest.test.ts checks that
  // readings write no audit event.
  'POST /api/v1/ingest': 'no audit: sensor readings',
  // OIDC single sign-on (B-103): sso.test.ts checks these events against a mock provider.
  'PUT /api/v1/sso/settings': 'sso.test.ts: settings.update without the client secret',
  'POST /api/v1/sso/test': 'reads only: discovery of an unsaved issuer',
  'POST /api/v1/users/:id/sso-unlink': 'sso.test.ts: user.sso_unlink, none when repeated',
  'PUT /api/v1/settings/permissions':
    'permission-settings.test.ts: settings.update with before and after, none when equal',
};

/** The ACCESS key ("METHOD /path/:param") of a request, or undefined. */
function routeKey(method: string, url: string): string | undefined {
  const path = url.split('?')[0] ?? '';
  return Object.keys(ACCESS).find((key) => {
    const [m, pattern] = key.split(' ') as [string, string];
    if (m !== method) return false;
    const regex = new RegExp(`^${pattern.replace(/:[a-z_]+/g, '[^/]+')}$`);
    return regex.test(path);
  });
}

/** The id of the row of `table` whose `column` is `value` (records created by imports). */
async function idOf(
  table: 'sites' | 'users' | 'assets' | 'parts',
  column: 'code' | 'email',
  value: string,
): Promise<string> {
  const row = await t.db
    .selectFrom(table)
    .select('id')
    .where(column as never, '=', value as never)
    .executeTakeFirstOrThrow();
  return row.id;
}

/** The site an audited record belongs to, from the record itself; null for site-less records. */
async function recordSite(entityType: string, entityId: string | null): Promise<string | null> {
  if (entityId === null) return null;
  switch (entityType) {
    case 'site':
      return entityId;
    case 'asset':
    case 'part_stock':
    case 'sensor':
    case 'rule':
    case 'alert':
    case 'pm_schedule':
    case 'stock_movement':
    case 'work_order':
    case 'work_request': {
      const table = (
        {
          asset: 'assets',
          part_stock: 'part_stock',
          sensor: 'sensors',
          rule: 'rules',
          alert: 'alerts',
          pm_schedule: 'pm_schedules',
          stock_movement: 'stock_movements',
          work_order: 'work_orders',
          work_request: 'work_requests',
        } as const
      )[entityType];
      const row = await t.db
        .selectFrom(table)
        .select('site_id')
        .where('id', '=', entityId)
        .executeTakeFirstOrThrow();
      return row.site_id;
    }
    case 'lookup':
    case 'asset_type':
    case 'pm_template':
    case 'part':
    case 'user':
    case 'api_key':
    case 'file':
    // Settings and backup runs belong to no site (B-100).
    case 'setting':
    case 'backup':
      return null;
    default:
      throw new Error(`Add the site rule of entity type ${entityType} to recordSite()`);
  }
}

describe('every change is audited (M2 "done when", M5 audit coverage review)', () => {
  test('each mutation writes exactly one audit event: action, actor, record, site and time', async () => {
    const admin = as.admin as SignedIn;
    const manager = as.manager as SignedIn;
    const covered = new Set<string>();

    /**
     * Calls a mutating route and checks the audit events it wrote: exactly `action` (or every
     * action, in any order, when several), each by `who` at the request time, about a record
     * that exists, with that record's site. `entity` is the record of a single event: by
     * default the first id in the path, else the `id` the answer created.
     */
    async function expectAudited<T>(
      action: string | string[],
      who: SignedIn,
      method: 'POST' | 'PATCH' | 'PUT',
      url: string,
      payload?: Record<string, unknown> | { raw: Buffer; type: string },
      options: { entity?: string | ((body: T) => Promise<string> | string) } = {},
    ): Promise<T> {
      const key = routeKey(method, url);
      expect(key, `${method} ${url} is not in ACCESS`).toBeDefined();
      covered.add(key as string);
      const before = await t.db.selectFrom('audit_events').select('id').execute();
      const raw =
        payload && Buffer.isBuffer(payload.raw) ? (payload as { raw: Buffer; type: string }) : null;
      const res = await t.app.inject({
        method,
        url,
        headers: raw ? { ...who.headers, 'content-type': raw.type } : who.headers,
        ...(raw ? { payload: raw.raw } : payload ? { payload } : {}),
      });
      expect(res.statusCode, `${action}: ${res.body}`).toBeLessThan(300);
      const body = (res.body ? res.json() : null) as T;
      const known = new Set(before.map((e) => e.id));
      const added = (await t.db.selectFrom('audit_events').selectAll().execute()).filter(
        (e) => !known.has(e.id),
      );
      expect(added.map((e) => e.action).sort(), url).toEqual(
        Array.isArray(action) ? [...action].sort() : [action],
      );
      for (const event of added) {
        const label = `${event.action} ${url}`;
        expect({ type: event.actor_type, id: event.actor_id }, label).toEqual({
          type: 'user',
          id: who.user.id,
        });
        expect(event.occurred_at, label).toEqual(NOW);
        expect(event.entity_id, label).not.toBeNull();
        expect(event.site_id, label).toBe(await recordSite(event.entity_type, event.entity_id));
      }
      if (!Array.isArray(action)) {
        const firstId = url.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
        const expected =
          typeof options.entity === 'function'
            ? await options.entity(body)
            : (options.entity ?? firstId?.[0] ?? (body as { id?: string } | null)?.id);
        expect(added[0]?.entity_id, `${action} ${url}: record`).toBe(expected);
      }
      return body;
    }

    // Sites.
    const site = await expectAudited<{ id: string }>(
      'site.create',
      admin,
      'POST',
      '/api/v1/sites',
      {
        op_id: newId(),
        code: 'AUDITED',
        name: 'Audited',
        time_zone: 'UTC',
      },
    );
    await expectAudited('site.update', admin, 'PATCH', `/api/v1/sites/${site.id}`, {
      version: 1,
      name: 'Audited 2',
    });
    await expectAudited('site.archive', admin, 'POST', `/api/v1/sites/${site.id}/archive`);
    await expectAudited('site.restore', admin, 'POST', `/api/v1/sites/${site.id}/restore`);
    await expectAudited(
      'site.create',
      admin,
      'POST',
      '/api/v1/sites/import',
      { csv: 'code,name,time_zone\nIMPORTED,Imported,UTC', dry_run: false },
      { entity: () => idOf('sites', 'code', 'IMPORTED') },
    );

    // Lookups (by a manager: they may change them too).
    const lookup = await expectAudited<{ id: string }>(
      'lookup.create',
      manager,
      'POST',
      '/api/v1/lookups',
      {
        op_id: newId(),
        category: 'criticality',
        code: 'AUDITED',
        label: 'Audited',
      },
    );
    await expectAudited('lookup.update', manager, 'PATCH', `/api/v1/lookups/${lookup.id}`, {
      version: 1,
      label: 'Audited 2',
    });
    await expectAudited('lookup.archive', manager, 'POST', `/api/v1/lookups/${lookup.id}/archive`);
    await expectAudited('lookup.restore', manager, 'POST', `/api/v1/lookups/${lookup.id}/restore`);

    // Asset types (by a manager).
    const type = await expectAudited<{ id: string }>(
      'asset_type.create',
      manager,
      'POST',
      '/api/v1/asset-types',
      { op_id: newId(), code: 'AUDITED', name: 'Audited' },
    );
    await expectAudited('asset_type.update', manager, 'PATCH', `/api/v1/asset-types/${type.id}`, {
      version: 1,
      name: 'Audited 2',
    });
    await expectAudited(
      'asset_type.archive',
      manager,
      'POST',
      `/api/v1/asset-types/${type.id}/archive`,
    );
    await expectAudited(
      'asset_type.restore',
      manager,
      'POST',
      `/api/v1/asset-types/${type.id}/restore`,
    );

    // PM templates (by a manager).
    const template = await expectAudited<{ id: string }>(
      'pm_template.create',
      manager,
      'POST',
      '/api/v1/pm-templates',
      { op_id: newId(), name: 'Audited template' },
    );
    await expectAudited(
      'pm_template.update',
      manager,
      'PATCH',
      `/api/v1/pm-templates/${template.id}`,
      { version: 1, name: 'Audited template 2' },
    );
    await expectAudited(
      'pm_template.archive',
      manager,
      'POST',
      `/api/v1/pm-templates/${template.id}/archive`,
    );
    await expectAudited(
      'pm_template.restore',
      manager,
      'POST',
      `/api/v1/pm-templates/${template.id}/restore`,
    );

    // Assets (by a manager of site A).
    const asset = await expectAudited<{ id: string }>(
      'asset.create',
      manager,
      'POST',
      '/api/v1/assets',
      {
        op_id: newId(),
        site_id: siteA.id,
        kind: 'location',
        code: 'AUDITED-HALL',
        name: 'Audited hall',
      },
    );
    await expectAudited('asset.update', manager, 'PATCH', `/api/v1/assets/${asset.id}`, {
      version: 1,
      name: 'Audited hall 2',
    });
    await expectAudited('asset.archive', manager, 'POST', `/api/v1/assets/${asset.id}/archive`);
    await expectAudited('asset.restore', manager, 'POST', `/api/v1/assets/${asset.id}/restore`);
    await expectAudited('asset.status', manager, 'POST', `/api/v1/assets/${asset.id}/status`, {
      version: 4,
      status: 'down',
    });
    await expectAudited(
      'asset.create',
      manager,
      'POST',
      '/api/v1/assets/import',
      { csv: 'site,code,name,kind\nALPHA,IMPORTED-HALL,Imported hall,location', dry_run: false },
      { entity: () => idOf('assets', 'code', 'IMPORTED-HALL') },
    );

    // PM schedules (by a manager of site A).
    const schedule = await expectAudited<{ id: string }>(
      'pm_schedule.create',
      manager,
      'POST',
      '/api/v1/pm-schedules',
      {
        op_id: newId(),
        asset_id: asset.id,
        template_id: template.id,
        recurrence: 'fixed',
        interval_count: 1,
        interval_unit: 'months',
        anchor_on: '2026-12-01',
      },
    );
    await expectAudited(
      'pm_schedule.update',
      manager,
      'PATCH',
      `/api/v1/pm-schedules/${schedule.id}`,
      { version: 1, priority: 'high' },
    );
    await expectAudited(
      'pm_schedule.archive',
      manager,
      'POST',
      `/api/v1/pm-schedules/${schedule.id}/archive`,
    );
    await expectAudited(
      'pm_schedule.restore',
      manager,
      'POST',
      `/api/v1/pm-schedules/${schedule.id}/restore`,
    );

    // Parts (by a manager: the catalog is global; stock and links of site A).
    const unit = await insertLookup(t.db, { category: 'unit' });
    const part = await expectAudited<{ id: string }>(
      'part.create',
      manager,
      'POST',
      '/api/v1/parts',
      {
        op_id: newId(),
        code: 'AUDITED-PART',
        name: 'Audited part',
        unit_id: unit.id,
      },
    );
    await expectAudited('part.update', manager, 'PATCH', `/api/v1/parts/${part.id}`, {
      version: 1,
      name: 'Audited part 2',
    });
    const stock = await expectAudited<{ id: string }>(
      'part_stock.create',
      manager,
      'PUT',
      `/api/v1/parts/${part.id}/stock/${siteA.id}`,
      { reorder_point: 2 },
      { entity: (body) => body.id },
    );
    await expectAudited(
      'part_stock.update',
      manager,
      'PUT',
      `/api/v1/parts/${part.id}/stock/${siteA.id}`,
      { version: 1, reorder_point: 3 },
      { entity: stock.id },
    );
    await expectAudited(
      'asset.part_link',
      manager,
      'PUT',
      `/api/v1/assets/${asset.id}/parts/${part.id}`,
      { linked: true },
      { entity: asset.id },
    );
    await expectAudited(
      'asset.part_unlink',
      manager,
      'PUT',
      `/api/v1/assets/${asset.id}/parts/${part.id}`,
      { linked: false },
      { entity: asset.id },
    );
    await expectAudited('part.archive', manager, 'POST', `/api/v1/parts/${part.id}/archive`);
    await expectAudited('part.restore', manager, 'POST', `/api/v1/parts/${part.id}/restore`);
    type Moved = { movement: { id: string } };
    await expectAudited<Moved>(
      'stock.receive',
      manager,
      'POST',
      `/api/v1/parts/${part.id}/movements`,
      { op_id: newId(), site_id: siteA.id, movement_type: 'receive', quantity: 5 },
      { entity: (body) => body.movement.id },
    );
    await expectAudited<Moved>(
      'stock.adjust',
      manager,
      'POST',
      `/api/v1/parts/${part.id}/movements`,
      { op_id: newId(), site_id: siteA.id, movement_type: 'adjust', quantity: -1, reason: 'Count' },
      { entity: (body) => body.movement.id },
    );
    await expectAudited(
      'part.create',
      manager,
      'POST',
      '/api/v1/parts/import',
      { csv: `code,name,unit\nIMPORTED-PART,Imported part,${unit.code}`, dry_run: false },
      { entity: () => idOf('parts', 'code', 'IMPORTED-PART') },
    );
    await expectAudited(
      'part_stock.create',
      manager,
      'POST',
      '/api/v1/parts/stock/import',
      { csv: 'site,part,reorder_point\nALPHA,IMPORTED-PART,1', dry_run: false },
      {
        entity: async () =>
          (
            await t.db
              .selectFrom('part_stock as s')
              .innerJoin('parts as p', 'p.id', 's.part_id')
              .select('s.id')
              .where('p.code', '=', 'IMPORTED-PART')
              .executeTakeFirstOrThrow()
          ).id,
      },
    );

    // Sensors (by a manager of site A, B-89).
    const sensorAsset = await insertAsset(t.db, { site_id: siteA.id, code: 'AUDIT-SENSORS' });
    const sensor = await expectAudited<{ id: string }>(
      'sensor.create',
      manager,
      'POST',
      `/api/v1/assets/${sensorAsset.id}/sensors`,
      { op_id: newId(), sensor_key: 'pressure', unit: 'bar', kind: 'gauge' },
      // The record is the new sensor, not the asset in the path.
      { entity: (body) => body.id },
    );
    await expectAudited('sensor.update', manager, 'PATCH', `/api/v1/sensors/${sensor.id}`, {
      version: 1,
      unit: 'kPa',
    });
    await expectAudited('sensor.archive', manager, 'POST', `/api/v1/sensors/${sensor.id}/archive`);
    await expectAudited('sensor.restore', manager, 'POST', `/api/v1/sensors/${sensor.id}/restore`);
    // A meter reading entered by a technician of the site (B-99).
    const meter = await insertSensor(t.db, {
      site_id: siteA.id,
      asset_id: sensorAsset.id,
      sensor_key: 'hours',
      unit: 'h',
      kind: 'counter',
    });
    await expectAudited(
      'sensor.reading',
      as.technician as SignedIn,
      'POST',
      `/api/v1/sensors/${meter.id}/readings`,
      { value: 120, at: NOW.toISOString() },
    );
    await expectAudited(
      'sensor.create',
      manager,
      'POST',
      '/api/v1/sensors/import',
      { csv: 'asset,sensor_key,unit,kind\nAUDIT-SENSORS,temp,°C,gauge', dry_run: false },
      {
        entity: async () =>
          (
            await t.db
              .selectFrom('sensors')
              .select('id')
              .where('asset_id', '=', sensorAsset.id)
              .where('sensor_key', '=', 'temp')
              .executeTakeFirstOrThrow()
          ).id,
      },
    );

    // Rules on that sensor (B-97).
    const rule = await expectAudited<{ id: string }>(
      'rule.create',
      manager,
      'POST',
      `/api/v1/sensors/${sensor.id}/rules`,
      { op_id: newId(), name: 'Pressure high', operator: '>', threshold: 6, action: 'alert' },
      { entity: (body) => body.id },
    );
    await expectAudited('rule.update', manager, 'PATCH', `/api/v1/rules/${rule.id}`, {
      version: 1,
      threshold: 7,
    });
    await expectAudited('rule.archive', manager, 'POST', `/api/v1/rules/${rule.id}/archive`);
    await expectAudited('rule.restore', manager, 'POST', `/api/v1/rules/${rule.id}/restore`);

    // An alert of that rule, acknowledged by a technician of the site (B-98).
    const alert = await insertAlert(t.db, { site_id: siteA.id, rule_id: rule.id });
    await expectAudited(
      'alert.acknowledge',
      as.technician as SignedIn,
      'POST',
      `/api/v1/alerts/${alert.id}/acknowledge`,
    );

    // Work orders (by a manager of site A).
    const wo = await expectAudited<{ id: string }>(
      'work_order.create',
      manager,
      'POST',
      '/api/v1/work-orders',
      { op_id: newId(), site_id: siteA.id, title: 'Audited work' },
    );
    for (const movement_type of ['consume', 'return'] as const) {
      await expectAudited<Moved>(
        `stock.${movement_type}`,
        manager,
        'POST',
        `/api/v1/work-orders/${wo.id}/parts`,
        { op_id: newId(), part_id: part.id, movement_type, quantity: 1 },
        { entity: (body) => body.movement.id },
      );
    }
    await expectAudited('work_order.update', manager, 'PATCH', `/api/v1/work-orders/${wo.id}`, {
      version: 1,
      priority: 'high',
    });
    const item = await expectAudited<{ id: string }>(
      'work_order.checklist_add',
      manager,
      'POST',
      `/api/v1/work-orders/${wo.id}/checklist`,
      { op_id: newId(), label: 'Audited step' },
    );
    await expectAudited(
      'work_order.checklist_update',
      manager,
      'PATCH',
      `/api/v1/work-orders/${wo.id}/checklist/${item.id}`,
      { is_required: true },
    );
    const second = await expectAudited<{ id: string }>(
      'work_order.checklist_add',
      manager,
      'POST',
      `/api/v1/work-orders/${wo.id}/checklist`,
      { op_id: newId(), label: 'Second step' },
    );
    await expectAudited(
      'work_order.checklist_reorder',
      manager,
      'POST',
      `/api/v1/work-orders/${wo.id}/checklist/order`,
      { item_ids: [second.id, item.id] },
    );
    await expectAudited('work_order.note', manager, 'POST', `/api/v1/work-orders/${wo.id}/notes`, {
      op_id: newId(),
      body: 'Audited note',
    });
    const photo = await insertFile(t.db, { uploaded_by: manager.user.id });
    await expectAudited(
      'work_order.photo',
      manager,
      'POST',
      `/api/v1/work-orders/${wo.id}/photos`,
      {
        op_id: newId(),
        file_id: photo.id,
      },
    );
    await expectAudited('work_order.labor', manager, 'POST', `/api/v1/work-orders/${wo.id}/labor`, {
      op_id: newId(),
      minutes: 30,
    });
    await expectAudited(
      'work_order.checklist_result',
      manager,
      'POST',
      `/api/v1/work-orders/${wo.id}/checklist/${item.id}/result`,
      { op_id: newId(), result: 'ok' },
    );
    await expectAudited(
      'work_order.transition',
      manager,
      'POST',
      `/api/v1/work-orders/${wo.id}/transition`,
      { op_id: newId(), transition: 'cancel', reason: 'Audited cancel' },
    );

    // Work requests (submitted and reviewed by the manager of site A).
    const request = await expectAudited<{ id: string }>(
      'work_request.create',
      manager,
      'POST',
      '/api/v1/work-requests',
      { op_id: newId(), site_id: siteA.id, description: 'Audited request' },
    );
    await expectAudited(
      'work_request.reject',
      manager,
      'POST',
      `/api/v1/work-requests/${request.id}/reject`,
      {
        reason: 'Audited rejection',
      },
    );
    const toConvert = await expectAudited<{ id: string }>(
      'work_request.create',
      manager,
      'POST',
      '/api/v1/work-requests',
      { op_id: newId(), site_id: siteA.id, description: 'Audited conversion' },
    );
    // Converting creates the WO too: one event for each record.
    await expectAudited(
      ['work_request.convert', 'work_order.create'],
      manager,
      'POST',
      `/api/v1/work-requests/${toConvert.id}/convert`,
      { op_id: newId() },
    );

    // Request routing (by the manager of site A).
    const category = await insertLookup(t.db, { category: 'work_category' });
    await expectAudited(
      'request_route.update',
      manager,
      'PUT',
      `/api/v1/sites/${siteA.id}/request-routes/${category.id}`,
      { user_ids: [manager.user.id] },
    );
    // Recategorizing (now that work categories exist, requests need one, B-30).
    const otherCategory = await insertLookup(t.db, { category: 'work_category' });
    const toRecategorize = await expectAudited<{ id: string }>(
      'work_request.create',
      manager,
      'POST',
      '/api/v1/work-requests',
      {
        op_id: newId(),
        site_id: siteA.id,
        category_id: category.id,
        description: 'Audited recategorize',
      },
    );
    await expectAudited(
      'work_request.recategorize',
      manager,
      'PATCH',
      `/api/v1/work-requests/${toRecategorize.id}`,
      { version: 1, category_id: otherCategory.id },
    );

    // Files: an upload not attached yet has no site (B-47).
    await expectAudited('file.upload', manager, 'PUT', `/api/v1/files/${newId()}`, {
      raw: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]),
      type: 'image/jpeg',
    });

    // Users.
    const user = await expectAudited<{ id: string; email: string }>(
      'user.create',
      admin,
      'POST',
      '/api/v1/users',
      {
        op_id: newId(),
        email: 'audited@example.test',
        name: 'Audited',
        role: 'technician',
        site_ids: [siteA.id],
        temporary_password: 'temporary-pass-1',
      },
    );
    await expectAudited('user.update', admin, 'PATCH', `/api/v1/users/${user.id}`, {
      version: 1,
      name: 'Audited 2',
    });
    await expectAudited('user.disable', admin, 'POST', `/api/v1/users/${user.id}/disable`);
    await expectAudited('user.enable', admin, 'POST', `/api/v1/users/${user.id}/enable`);
    await expectAudited(
      'user.password_reset',
      admin,
      'POST',
      `/api/v1/users/${user.id}/temporary-password`,
      {
        password: 'temporary-pass-2',
      },
    );
    await expectAudited(
      'user.create',
      admin,
      'POST',
      '/api/v1/users/import',
      {
        csv: 'email,name,role,sites\nimported@example.test,Imported,requester,ALPHA',
        dry_run: false,
      },
      { entity: () => idOf('users', 'email', 'imported@example.test') },
    );

    // API keys.
    const key = await expectAudited<{ api_key: { id: string } }>(
      'api_key.create',
      admin,
      'POST',
      '/api/v1/api-keys',
      {
        op_id: newId(),
        name: 'Audited key',
        site_ids: [siteA.id],
      },
      { entity: (body) => body.api_key.id },
    );
    await expectAudited(
      'api_key.revoke',
      admin,
      'POST',
      `/api/v1/api-keys/${key.api_key.id}/revoke`,
    );

    // The System page (B-100): backup settings and Back up now.
    await expectAudited(
      'settings.update',
      admin,
      'PUT',
      '/api/v1/backups/settings',
      { enabled: true, time: '03:00', keep: 5, reserve_gb: 3 },
      { entity: 'backup' },
    );
    // A run started by the route × role tests may still be recording its result.
    for (let i = 0; i < 200; i++) {
      const job = await t.db
        .selectFrom('job_state')
        .select('last_status')
        .where('job_name', '=', 'backup.daily')
        .executeTakeFirst();
      if (job?.last_status !== 'running') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await expectAudited('backup.run', admin, 'POST', '/api/v1/backups/run');

    // The user's own account: sign in, change the password, sign out.
    const password = 'own-password-123';
    const self = await insertUser(t.db, {
      email: 'self@example.test',
      role: 'technician',
      password_hash: await hashPassword(password),
    });
    const before = await t.db.selectFrom('audit_events').select('id').execute();
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: SAME_ORIGIN,
      payload: { email: self.email, password },
    });
    expect(login.statusCode).toBe(200);
    const token = login.cookies.find((c) => c.name === 'manqi_session')?.value as string;
    const selfHeaders = { ...SAME_ORIGIN, cookie: `manqi_session=${token}` };
    const changed = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      headers: selfHeaders,
      payload: { current_password: password, new_password: 'own-password-456' },
    });
    expect(changed.statusCode).toBe(200);
    await t.app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: selfHeaders });
    const known = new Set(before.map((e) => e.id));
    const added = (
      await t.db.selectFrom('audit_events').selectAll().orderBy('id').execute()
    ).filter((e) => !known.has(e.id));
    expect(added.map((e) => e.action)).toEqual([
      'auth.login',
      'user.password_change',
      'auth.logout',
    ]);
    for (const event of added) {
      expect(event, event.action).toMatchObject({
        actor_type: 'user',
        actor_id: self.id,
        entity_type: 'user',
        entity_id: self.id,
        site_id: null,
        occurred_at: NOW,
      });
    }
    for (const key of [
      'POST /api/v1/auth/login',
      'POST /api/v1/auth/password',
      'POST /api/v1/auth/logout',
    ]) {
      covered.add(key);
    }

    // Every mutating route is checked here or named in AUDITED_ELSEWHERE, never both.
    const mutating = Object.keys(ACCESS).filter((key) => !key.startsWith('GET '));
    const unchecked = mutating.filter((key) => !covered.has(key) && !(key in AUDITED_ELSEWHERE));
    expect(unchecked, 'mutating routes without an audit check').toEqual([]);
    expect(Object.keys(AUDITED_ELSEWHERE).filter((key) => covered.has(key))).toEqual([]);
    expect(Object.keys(AUDITED_ELSEWHERE).filter((key) => !(key in ACCESS))).toEqual([]);
  });
});
