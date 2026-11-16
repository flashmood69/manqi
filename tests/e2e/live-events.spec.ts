// M8 "Done when" (IMPLEMENTATION_PLAN.md; ARCHITECTURE §13, DECISIONS A-10, B-11, B-66, B-70):
// a manager assigns a work order and the technician's open "My work" page shows it, with an
// in-app notification, without a reload.

import { type Browser, expect, type Page, type TestInfo, test } from '@playwright/test';
import { createDb } from '../../src/server/db/connection.ts';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { newId } from '../../src/shared/ids.ts';
import { databaseUrl } from '../helpers/testDatabase.ts';
import { E2E_PASSWORD } from './users.ts';

/** A user of `role` with `siteId`, inserted like auth.setup.ts inserts the e2e users. */
async function insertUser(
  email: string,
  name: string,
  role: 'manager' | 'technician',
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
        role,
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

/** A signed-in page of its own for `email`, at the project's viewport. */
async function signedInPage(browser: Browser, testInfo: TestInfo, email: string): Promise<Page> {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ...(testInfo.project.use.viewport ? { viewport: testInfo.project.use.viewport } : {}),
  });
  const signIn = await context.request.post('/api/v1/auth/login', {
    data: { email, password: E2E_PASSWORD },
  });
  expect(signIn.status()).toBe(200);
  return context.newPage();
}

test('a work order assigned by a manager appears on the technician’s open page, with a notification', async ({
  page,
  browser,
}, testInfo) => {
  // Unique per project and run: the e2e database survives local re-runs.
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}${Date.now() % 1_000_000}`;
  const origin = {
    origin: new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin,
  };

  // The admin prepares a site, a manager, a technician and an unassigned work order.
  const site = await page.request.post('/api/v1/sites', {
    headers: origin,
    data: { op_id: newId(), code: `L${run}`, name: `Live plant ${run}`, time_zone: 'UTC' },
  });
  expect(site.status()).toBe(201);
  const siteId = ((await site.json()) as { id: string }).id;
  const managerEmail = `e2e-live-mia-${run.toLowerCase()}@example.test`;
  const technicianEmail = `e2e-live-tim-${run.toLowerCase()}@example.test`;
  await insertUser(managerEmail, `Mia ${run}`, 'manager', siteId);
  const technicianId = await insertUser(technicianEmail, `Tim ${run}`, 'technician', siteId);

  const mia = await signedInPage(browser, testInfo, managerEmail);
  const tim = await signedInPage(browser, testInfo, technicianEmail);
  try {
    const created = await mia.request.post('/api/v1/work-orders', {
      headers: origin,
      data: { op_id: newId(), site_id: siteId, title: `Grease bearings ${run}` },
    });
    expect(created.status()).toBe(201);
    const wo = (await created.json()) as { id: string; version: number };

    // The technician has nothing to do yet, and the event stream is open.
    const stream = tim.waitForResponse((res) => res.url().endsWith('/api/v1/events'));
    await tim.goto('/my-work');
    await expect(tim.getByText('Nothing is assigned to you right now.')).toBeVisible();
    expect((await stream).status()).toBe(200);

    // The manager assigns it; the technician's page updates by itself.
    const assigned = await mia.request.patch(`/api/v1/work-orders/${wo.id}`, {
      headers: origin,
      data: { version: wo.version, assignee_id: technicianId },
    });
    expect(assigned.status(), await assigned.text()).toBe(200);
    await expect(tim.getByText(`Grease bearings ${run}`)).toBeVisible();
    // The assignment notification reaches the bell by the same stream.
    await expect(tim.getByRole('link', { name: 'Notifications: 1 unread' }).first()).toBeVisible();
    await tim.getByRole('link', { name: 'Notifications: 1 unread' }).first().click();
    await expect(
      tim.getByRole('button', { name: new RegExp(`was assigned to you: Grease bearings ${run}`) }),
    ).toBeVisible();
  } finally {
    await mia.context().close();
    await tim.context().close();
  }
});
