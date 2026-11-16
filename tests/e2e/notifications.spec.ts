// In-app notifications (DECISIONS B-11, B-67): the bell counts unread notifications, the list
// opens one, marks it read and goes to its record; a new one appears without a reload.

import { expect, test } from '@playwright/test';
import { createDb } from '../../src/server/db/connection.ts';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { notify } from '../../src/server/modules/notifications/service.ts';
import { newId } from '../../src/shared/ids.ts';
import { databaseUrl } from '../helpers/testDatabase.ts';
import { E2E_PASSWORD } from './users.ts';

test('the bell counts, the list opens a notification and marks it read', async ({
  page,
  browser,
  browserName,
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

  // The admin prepares a site and a work order; a technician of the site of its own.
  const created = await page.request.post('/api/v1/sites', {
    headers: origin,
    data: { op_id: newId(), code: `N${run}`, name: `Notify plant ${run}`, time_zone: 'UTC' },
  });
  expect(created.status()).toBe(201);
  const siteId = ((await created.json()) as { id: string }).id;
  const wo = await page.request.post('/api/v1/work-orders', {
    headers: origin,
    data: { op_id: newId(), site_id: siteId, title: `Check valve ${run}` },
  });
  expect(wo.status()).toBe(201);
  const { id: woId, number } = (await wo.json()) as { id: string; number: number };

  const email = `e2e-notify-${run.toLowerCase()}@example.test`;
  const db = createDb({ databaseUrl: databaseUrl('manqi_e2e'), onPoolError: () => undefined });
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ...(testInfo.project.use.viewport ? { viewport: testInfo.project.use.viewport } : {}),
  });
  try {
    const userId = newId();
    const now = new Date();
    await db
      .insertInto('users')
      .values({
        id: userId,
        email,
        name: `Nina ${run}`,
        role: 'technician',
        password_hash: await hashPassword(E2E_PASSWORD),
        created_at: now,
        updated_at: now,
      })
      .execute();
    await db
      .insertInto('user_sites')
      .values({ user_id: userId, site_id: siteId, created_at: now })
      .execute();
    const signIn = await context.request.post('/api/v1/auth/login', {
      data: { email, password: E2E_PASSWORD },
    });
    expect(signIn.status()).toBe(200);
    const nina = await context.newPage();

    const stream = nina.waitForResponse((res) => res.url().endsWith('/api/v1/events'));
    await nina.goto('/notifications');
    await expect(nina.getByText('No unread notifications.')).toBeVisible();
    await expect(nina.getByRole('heading', { name: 'Push on this device' })).toBeVisible();
    if (browserName === 'chromium') {
      // The built service worker (/sw.js) registers and becomes active in a real browser. The
      // push states themselves are covered by component tests: headless Chromium always
      // reports notifications as denied.
      const script = await nina.evaluate(async () => {
        await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        const registration = await navigator.serviceWorker.ready;
        return registration.active?.scriptURL ?? null;
      });
      expect(script).toMatch(/\/sw\.js$/);
    }
    await stream;

    // The next M8 task sends these from the services; here one is written directly.
    await notify(db, new Date(), {
      user_ids: [userId],
      kind: 'wo_assigned',
      site_id: siteId,
      entity_type: 'work_order',
      entity_id: woId,
      params: { number: `WO-${String(number).padStart(6, '0')}`, title: `Check valve ${run}` },
    });

    // Without a reload: the bell and the list update from the event stream.
    await expect(nina.getByRole('link', { name: 'Notifications: 1 unread' }).first()).toBeVisible();
    const entry = nina.getByRole('button', { name: new RegExp(`Check valve ${run}`) });
    await expect(entry).toBeVisible();
    await expect(nina.getByRole('button', { name: 'Mark all as read' })).toBeEnabled();

    await entry.click();
    await expect(nina).toHaveURL(new RegExp(`/work-orders/${woId}$`));
    await expect(
      nina.getByRole('link', { name: 'Notifications', exact: true }).first(),
    ).toBeVisible();
  } finally {
    await context.close();
    await db.destroy();
  }
});
