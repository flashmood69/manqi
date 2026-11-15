// QR labels (PRD AST-04, DECISIONS B-20, B-28, B-29): the label secret, scan resolution, the
// QR image per asset and the A4 label sheet.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { assetLabelUrl } from '../../src/server/modules/assets/labels.ts';
import { QR_SECRET_KEY, qrSecret } from '../../src/server/qr/secret.ts';
import { verifyLabelToken } from '../../src/server/qr/token.ts';
import { newId } from '../../src/shared/ids.ts';
import { insertAsset, insertSite } from '../factories.ts';
import { SAME_ORIGIN, type SignedIn, signedIn } from '../helpers/session.ts';
import { createTestApp, type TestApp } from '../helpers/testApp.ts';

const NOW = new Date('2026-11-15T09:00:00.000Z');
const PORTAL = 'https://report.example.test';

let t: TestApp;
let siteA: { id: string; code: string };
let siteB: { id: string };
let admin: SignedIn;
let manager: SignedIn;
let technician: SignedIn;
let requester: SignedIn;
let managerB: SignedIn;
let requesterB: SignedIn;

beforeAll(async () => {
  t = await createTestApp({ now: () => NOW, portalUrl: PORTAL });
  siteA = await insertSite(t.db, { code: 'QR-A' });
  siteB = await insertSite(t.db, { code: 'QR-B' });
  admin = await signedIn(t.db, 'admin');
  manager = await signedIn(t.db, 'manager', [siteA.id]);
  technician = await signedIn(t.db, 'technician', [siteA.id]);
  requester = await signedIn(t.db, 'requester', [siteA.id]);
  managerB = await signedIn(t.db, 'manager', [siteB.id]);
  requesterB = await signedIn(t.db, 'requester', [siteB.id]);
});
afterAll(() => t.close());

function get(url: string, who: SignedIn | null) {
  return t.app.inject({ method: 'GET', url, headers: who ? who.headers : SAME_ORIGIN });
}

/** Pages in a PDF: one `/Type /Page` dictionary each (`/Type /Pages` is the page tree). */
function pageCount(pdf: Buffer): number {
  return (pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
}

describe('qr.secret', () => {
  test('created once with 32 random bytes, audited without its value, then stable', async () => {
    await t.db.deleteFrom('settings').where('setting_key', '=', QR_SECRET_KEY).execute();
    const [first, second] = await Promise.all([qrSecret(t.db, NOW), qrSecret(t.db, NOW)]);
    expect(first.length).toBe(32);
    expect(second.equals(first)).toBe(true);
    expect((await qrSecret(t.db, NOW)).equals(first)).toBe(true);
    const events = await t.db
      .selectFrom('audit_events')
      .selectAll()
      .where('entity_id', '=', QR_SECRET_KEY)
      .execute();
    expect(events).toEqual([
      expect.objectContaining({
        action: 'setting.create',
        actor_type: 'system',
        entity_type: 'setting',
        details: {},
      }),
    ]);
  });
});

describe('label URL (B-28)', () => {
  test('portal URL, the code and a token of the asset id that verifies with the secret', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id, code: 'QR-P1' });
    const url = await assetLabelUrl({ db: t.db, now: NOW, portalUrl: PORTAL }, pump);
    const match = url.match(/^https:\/\/report\.example\.test\/a\/QR-P1\?k=([A-Za-z0-9_-]{16})$/);
    expect(match).not.toBeNull();
    const secret = await qrSecret(t.db, NOW);
    expect(verifyLabelToken(secret, pump.id, match?.[1])).toBe(true);
  });
});

describe('GET /api/v1/assets/resolve (B-29)', () => {
  let pump: { id: string; code: string; name: string };
  let gone: { id: string; code: string };

  beforeAll(async () => {
    pump = await insertAsset(t.db, { site_id: siteA.id, code: 'R-PUMP', name: 'Resolved pump' });
    gone = await insertAsset(t.db, { site_id: siteA.id, code: 'R-GONE', archived_at: NOW });
  });

  test('staff of the site get the asset; the code is matched case-insensitively', async () => {
    for (const who of [admin, manager, technician]) {
      const res = await get('/api/v1/assets/resolve?code=r-pump', who);
      expect(res.statusCode, who.user.role).toBe(200);
      expect(res.json()).toEqual({ result: 'asset', asset_id: pump.id });
    }
    // An archived asset still opens for staff (its page says it is archived).
    expect((await get('/api/v1/assets/resolve?code=R-GONE', manager)).json()).toEqual({
      result: 'asset',
      asset_id: gone.id,
    });
  });

  test('a requester of the site gets the request form with the asset (code and name only)', async () => {
    expect((await get('/api/v1/assets/resolve?code=R-PUMP', requester)).json()).toEqual({
      result: 'request',
      asset: {
        id: pump.id,
        site_id: siteA.id,
        code: 'R-PUMP',
        name: 'Resolved pump',
        kind: 'equipment',
      },
    });
    // No requests on archived assets.
    expect((await get('/api/v1/assets/resolve?code=R-GONE', requester)).json()).toEqual({
      result: 'no_access',
    });
  });

  test('another site and unknown codes look the same; the token is ignored', async () => {
    for (const who of [managerB, requesterB]) {
      expect((await get('/api/v1/assets/resolve?code=R-PUMP&k=whatever', who)).json()).toEqual({
        result: 'no_access',
      });
    }
    expect((await get('/api/v1/assets/resolve?code=NO-SUCH-CODE', admin)).json()).toEqual({
      result: 'no_access',
    });
  });

  test('the code is required; signed out is 401', async () => {
    expect((await get('/api/v1/assets/resolve', manager)).statusCode).toBe(400);
    expect((await get('/api/v1/assets/resolve?code=', manager)).statusCode).toBe(400);
    expect((await get('/api/v1/assets/resolve?code=R-PUMP', null)).statusCode).toBe(401);
  });
});

describe('GET /api/v1/assets/:id/qr.svg', () => {
  test('an SVG QR code for admins and managers of the site', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id });
    for (const who of [admin, manager]) {
      const res = await get(`/api/v1/assets/${pump.id}/qr.svg`, who);
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('image/svg+xml; charset=utf-8');
      expect(res.headers['cache-control']).toBe('private, no-cache');
      expect(res.body).toMatch(/^<svg [^>]*viewBox="0 0 \d+ \d+"/);
    }
  });

  test('technicians and requesters 403; another site and unknown 404', async () => {
    const pump = await insertAsset(t.db, { site_id: siteA.id });
    for (const who of [technician, requester]) {
      expect((await get(`/api/v1/assets/${pump.id}/qr.svg`, who)).statusCode).toBe(403);
    }
    expect((await get(`/api/v1/assets/${pump.id}/qr.svg`, managerB)).statusCode).toBe(404);
    expect((await get(`/api/v1/assets/${newId()}/qr.svg`, admin)).statusCode).toBe(404);
  });
});

describe('GET /api/v1/assets/labels.pdf', () => {
  let labelSite: { id: string };
  let labelManager: SignedIn;

  beforeAll(async () => {
    labelSite = await insertSite(t.db, { code: 'LBL' });
    labelManager = await signedIn(t.db, 'manager', [labelSite.id]);
    await t.db
      .insertInto('assets')
      .values(
        Array.from({ length: 25 }, (_, i) => ({
          id: newId(),
          site_id: labelSite.id,
          kind: 'equipment' as const,
          code: `LBL-${String(i).padStart(3, '0')}`,
          name: `Label asset ${i}`,
          search_text: `lbl-${i} label asset`,
          created_at: NOW,
          updated_at: NOW,
        })),
      )
      .execute();
    await insertAsset(t.db, { site_id: labelSite.id, code: 'LBL-OLD', archived_at: NOW });
  });

  test('an A4 PDF with 24 labels per page, for the filtered list without archived assets', async () => {
    const res = await get('/api/v1/assets/labels.pdf', labelManager);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="asset-labels-20261115T090000Z.pdf"',
    );
    expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pageCount(res.rawPayload)).toBe(2);
  });

  test('start skips used positions on the first sheet; filters and a single id narrow it', async () => {
    const one = await get('/api/v1/assets/labels.pdf?q=lbl-1&start=24', labelManager);
    // lbl-1, lbl-10..19: 11 labels from position 24 → 1 on the first page, 10 on the second.
    expect(pageCount(one.rawPayload)).toBe(2);
    const pump = await insertAsset(t.db, { site_id: labelSite.id, code: 'LBL-ONE' });
    const single = await get(`/api/v1/assets/labels.pdf?id=${pump.id}`, labelManager);
    expect(single.statusCode).toBe(200);
    expect(pageCount(single.rawPayload)).toBe(1);
    const bad = await get('/api/v1/assets/labels.pdf?start=25', labelManager);
    expect(bad.statusCode).toBe(400);
  });

  test('nothing to print or more than 600 labels is refused', async () => {
    const none = await get('/api/v1/assets/labels.pdf?q=nothing-matches', labelManager);
    expect(none.statusCode).toBe(400);
    expect(none.json().error.details.issues).toEqual([
      { path: '', message: 'no assets match: nothing to print' },
    ]);
    const bigSite = await insertSite(t.db);
    await t.db
      .insertInto('assets')
      .values(
        Array.from({ length: 601 }, (_, i) => ({
          id: newId(),
          site_id: bigSite.id,
          kind: 'equipment' as const,
          code: `BIG-${i}`,
          name: `Big ${i}`,
          created_at: NOW,
          updated_at: NOW,
        })),
      )
      .execute();
    const many = await get(`/api/v1/assets/labels.pdf?site_id=${bigSite.id}`, admin);
    expect(many.statusCode).toBe(400);
    expect(many.json().error.details.issues).toEqual([
      { path: '', message: 'at most 600 labels per sheet (601 match): narrow the filter' },
    ]);
  });

  test('only assets of sites the manager manages; technicians and requesters 403', async () => {
    const foreign = await get(`/api/v1/assets/labels.pdf?site_id=${labelSite.id}`, manager);
    expect(foreign.statusCode).toBe(400);
    for (const who of [technician, requester]) {
      expect((await get('/api/v1/assets/labels.pdf', who)).statusCode).toBe(403);
    }
    expect((await get('/api/v1/assets/labels.pdf', null)).statusCode).toBe(401);
  });
});
