// Shared set-up of the technician e2e tests (technician.spec.ts, mobile.spec.ts): a site with
// failure codes and a unit, an asset with a stocked, linked part, a technician of the site and
// a work order assigned to them with one required checklist step. Names are unique per project
// and run, because the e2e database survives local re-runs.

import { type Browser, expect, type Page, type TestInfo } from '@playwright/test';
import { createDb } from '../../src/server/db/connection.ts';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { newId } from '../../src/shared/ids.ts';
import { databaseUrl } from '../helpers/testDatabase.ts';
import { E2E_PASSWORD } from './users.ts';

export async function insertTechnician(
  email: string,
  name: string,
  siteId: string,
): Promise<string> {
  const db = createDb({ databaseUrl: databaseUrl('manqi_e2e'), onPoolError: () => undefined });
  try {
    const id = newId();
    const now = new Date();
    await db
      .insertInto('users')
      .values({
        id,
        email,
        name,
        role: 'technician',
        password_hash: await hashPassword(E2E_PASSWORD),
        created_at: now,
        updated_at: now,
      })
      .execute();
    await db
      .insertInto('user_sites')
      .values({ user_id: id, site_id: siteId, created_at: now })
      .execute();
    return id;
  } finally {
    await db.destroy();
  }
}

/** A small photo drawn by the browser, as a camera picture stand-in. */
export async function photoFile(page: Page, color: string): Promise<Buffer> {
  const dataUrl = await page.evaluate((fill) => {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    context.fillStyle = fill;
    context.fillRect(0, 0, 800, 600);
    return canvas.toDataURL('image/png');
  }, color);
  return Buffer.from(dataUrl.split(',')[1] ?? '', 'base64');
}

/** A page of its own for `email`, on the project's device (phone size, touch). */
export async function signedInPage(
  browser: Browser,
  testInfo: TestInfo,
  email: string,
  options: { serviceWorkers?: 'allow' | 'block' } = {},
): Promise<Page> {
  const { viewport, isMobile, hasTouch, userAgent } = testInfo.project.use;
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    // These tests intercept requests with page.route(), which does not see the requests of a
    // page controlled by a service worker in WebKit (Playwright docs). The worker's own
    // behaviour is tested in shell.spec.ts.
    serviceWorkers: options.serviceWorkers ?? 'block',
    ...(viewport ? { viewport } : {}),
    ...(isMobile !== undefined ? { isMobile } : {}),
    ...(hasTouch !== undefined ? { hasTouch } : {}),
    ...(userAgent ? { userAgent } : {}),
  });
  const signIn = await context.request.post('/api/v1/auth/login', {
    data: { email, password: E2E_PASSWORD },
  });
  expect(signIn.status()).toBe(200);
  return context.newPage();
}

export type FieldWork = {
  run: string;
  site: { id: string };
  part: { id: string };
  wo: { id: string; number: number };
  /** `WO-000123`. */
  number: string;
  technicianEmail: string;
  technicianName: string;
};

/** Prepares the work as the signed-in admin of `page` (the default e2e session). */
export async function prepareFieldWork(page: Page, testInfo: TestInfo): Promise<FieldWork> {
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  const headers = {
    origin: new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin,
  };
  const send = async (method: 'post' | 'put', url: string, data: Record<string, unknown>) => {
    const res = await page.request[method](url, { headers, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBe(true);
    return (await res.json()) as { id: string; number: number };
  };

  const site = await send('post', '/api/v1/sites', {
    op_id: newId(),
    code: `T${run}`,
    name: `Field plant ${run}`,
    time_zone: 'UTC',
  });
  const lookup = (category: string, code: string, label: string) =>
    send('post', '/api/v1/lookups', {
      op_id: newId(),
      category,
      code: `${code}${run}`,
      label: `${label} ${run}`,
    });
  await lookup('failure_problem', 'LEAK', 'Leak');
  await lookup('failure_cause', 'WEAR', 'Wear');
  await lookup('failure_remedy', 'REPL', 'Replaced');
  const unit = await lookup('unit', 'PCS', 'Pieces');
  const asset = await send('post', '/api/v1/assets', {
    op_id: newId(),
    site_id: site.id,
    kind: 'equipment',
    code: `PUMP-${run}`,
    name: `Feed pump ${run}`,
  });
  const part = await send('post', '/api/v1/parts', {
    op_id: newId(),
    code: `SEAL-${run}`,
    name: `Shaft seal ${run}`,
    unit_id: unit.id,
  });
  await send('put', `/api/v1/parts/${part.id}/stock/${site.id}`, { reorder_point: null });
  await send('post', `/api/v1/parts/${part.id}/movements`, {
    op_id: newId(),
    site_id: site.id,
    movement_type: 'receive',
    quantity: 10,
  });
  await send('put', `/api/v1/assets/${asset.id}/parts/${part.id}`, { linked: true });
  const technicianEmail = `e2e-fay-${run.toLowerCase()}@example.test`;
  const technicianName = `Fay ${run}`;
  const technicianId = await insertTechnician(technicianEmail, technicianName, site.id);
  const wo = await send('post', '/api/v1/work-orders', {
    op_id: newId(),
    site_id: site.id,
    asset_id: asset.id,
    title: `Replace seal ${run}`,
    description:
      'Water drips at the shaft seal. Replace the seal, check the bearing for play and clean the area before restarting the pump.',
    assignee_id: technicianId,
  });
  await send('post', `/api/v1/work-orders/${wo.id}/checklist`, {
    op_id: newId(),
    label: 'Check the seal',
    is_required: true,
  });
  return {
    run,
    site,
    part,
    wo,
    number: `WO-${String(wo.number).padStart(6, '0')}`,
    technicianEmail,
    technicianName,
  };
}
