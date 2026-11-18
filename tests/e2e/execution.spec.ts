// M5 "Done when" (IMPLEMENTATION_PLAN.md): execute → complete with photo, labor and codes →
// verify → appears in the asset history; retries do not duplicate entries
// (PRD WO-04, WO-05, WO-08, WO-09, AST-05; DECISIONS B-04, B-47, B-49, B-50, B-52, B-53, B-54).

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

/** A real 2400 × 1800 PNG drawn by the browser, as a camera photo stand-in. */
async function photoFile(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2400;
    canvas.height = 1800;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    context.fillStyle = '#3366cc';
    context.fillRect(0, 0, 2400, 1800);
    context.fillStyle = '#ffcc00';
    context.fillRect(600, 450, 1200, 900);
    return canvas.toDataURL('image/png');
  });
  return Buffer.from(dataUrl.split(',')[1] ?? '', 'base64');
}

test('execute, complete with photo, labor and codes, verify, and see it in the asset history', async ({
  page,
  browser,
}, testInfo) => {
  // Codes unique per project and run: the e2e database survives local re-runs.
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}${Date.now() % 1_000_000}`;
  const origin = {
    origin: new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin,
  };

  // 1. The admin prepares a site, the failure codes and a labor category, an asset, a manager
  //    and a technician, and a work order for the technician with a required step.
  const post = async (url: string, data: Record<string, unknown>) => {
    const res = await page.request.post(url, { headers: origin, data });
    expect(res.status(), `${url}: ${await res.text()}`).toBe(201);
    return (await res.json()) as { id: string; number: number };
  };
  const site = await post('/api/v1/sites', {
    op_id: newId(),
    code: `X${run}`,
    name: `Execution plant ${run}`,
    time_zone: 'UTC',
  });
  const lookup = (category: string, code: string, label: string) =>
    post('/api/v1/lookups', {
      op_id: newId(),
      category,
      code: `${code}${run}`,
      label: `${label} ${run}`,
    });
  await lookup('failure_problem', 'LEAK', 'Leak');
  await lookup('failure_cause', 'WEAR', 'Wear');
  await lookup('failure_remedy', 'REPL', 'Replaced');
  await lookup('labor_category', 'MECH', 'Mechanical');
  const asset = await post('/api/v1/assets', {
    op_id: newId(),
    site_id: site.id,
    kind: 'equipment',
    code: `PUMP-${run}`,
    name: `Feed pump ${run}`,
  });
  const managerEmail = `e2e-mia-${run.toLowerCase()}@example.test`;
  const technicianEmail = `e2e-tim-${run.toLowerCase()}@example.test`;
  await insertUser(managerEmail, `Mia ${run}`, 'manager', site.id);
  const technicianId = await insertUser(technicianEmail, `Tim ${run}`, 'technician', site.id);
  const wo = await post('/api/v1/work-orders', {
    op_id: newId(),
    site_id: site.id,
    asset_id: asset.id,
    title: `Replace seal ${run}`,
    assignee_id: technicianId,
  });
  await post(`/api/v1/work-orders/${wo.id}/checklist`, {
    op_id: newId(),
    label: 'Check the seal',
    is_required: true,
  });
  const number = `WO-${String(wo.number).padStart(6, '0')}`;

  // 2. The technician executes it: start, checklist result, photo, labor, complete.
  const tim = await signedInPage(browser, testInfo, technicianEmail);
  try {
    await tim.goto(`/work-orders/${wo.id}`);
    await tim.getByRole('button', { name: 'Start' }).click();
    await expect(tim.getByRole('button', { name: 'Put on hold' })).toBeVisible();

    await tim.getByRole('button', { name: 'OK: Check the seal', exact: true }).click();
    await expect(tim.getByText('Required steps done: 1 of 1')).toBeVisible();

    await tim.getByLabel('Choose photos').setInputFiles({
      name: 'pump.png',
      mimeType: 'image/png',
      buffer: await photoFile(tim),
    });
    const photo = tim.getByRole('img', { name: new RegExp(`^Photo by Tim ${run}`) });
    await expect(photo).toBeVisible();
    // Resized in the browser: a JPEG of at most 1600 px (B-49).
    const size = await photo.evaluate((img: HTMLImageElement) =>
      img.decode().then(() => [img.naturalWidth, img.naturalHeight]),
    );
    expect(size).toEqual([1600, 1200]);

    await tim.getByLabel('Minutes').fill('45');
    await tim.getByLabel('Labor category').selectOption({ label: `Mechanical ${run}` });
    await tim.getByRole('button', { name: 'Log time' }).click();
    await expect(tim.getByText('Total: 45 min')).toBeVisible();

    await tim.getByRole('button', { name: 'Complete' }).click();
    const complete = tim.getByRole('dialog', { name: `Complete: ${number}` });
    await complete.getByLabel('Problem').selectOption({ label: `Leak ${run}` });
    await complete.getByLabel('Cause').selectOption({ label: `Wear ${run}` });
    await complete.getByLabel('Remedy').selectOption({ label: `Replaced ${run}` });
    await complete.getByLabel('Completion note (optional)').fill('Seal replaced, no drips.');
    await complete.getByRole('button', { name: 'Complete' }).click();
    await expect(complete).toBeHidden();
    await expect(tim.getByText(new RegExp(`^Completed by Tim ${run}`))).toBeVisible();
    // The technician cannot verify their own work.
    await expect(tim.getByRole('button', { name: 'Verify' })).toHaveCount(0);

    // 3. Retries do not duplicate entries: the same command sent twice records it once.
    const headers = origin;
    const labor = { op_id: newId(), minutes: 5 };
    for (let i = 0; i < 2; i++) {
      const res = await tim.request.post(`/api/v1/work-orders/${wo.id}/labor`, {
        headers,
        data: labor,
      });
      expect(res.status()).toBe(201);
    }
    const note = { op_id: newId(), body: `Retried note ${run}` };
    for (let i = 0; i < 2; i++) {
      expect(
        (
          await tim.request.post(`/api/v1/work-orders/${wo.id}/notes`, { headers, data: note })
        ).status(),
      ).toBe(201);
    }
    const events = (await (
      await tim.request.get(`/api/v1/work-orders/${wo.id}/events`)
    ).json()) as { event_type: string; minutes: number | null; body: string | null }[];
    expect(events.filter((e) => e.event_type === 'labor').map((e) => e.minutes)).toEqual([45, 5]);
    expect(events.filter((e) => e.body === `Retried note ${run}`)).toHaveLength(1);
    expect(events.filter((e) => e.event_type === 'photo')).toHaveLength(1);
  } finally {
    await tim.context().close();
  }

  // 4. The manager verifies it, after confirming who completed it.
  const mia = await signedInPage(browser, testInfo, managerEmail);
  try {
    await mia.goto(`/work-orders/${wo.id}`);
    await expect(mia.getByText('Problem')).toBeVisible();
    await expect(mia.getByText(`Leak ${run}`)).toBeVisible();
    await mia.getByRole('button', { name: 'Verify' }).click();
    const verify = mia.getByRole('dialog', { name: `Verify: ${number}` });
    await expect(verify.getByText(new RegExp(`Completed by Tim ${run}`))).toBeVisible();
    await verify.getByRole('button', { name: 'Verify' }).click();
    await expect(verify).toBeHidden();
    await expect(mia.getByText(new RegExp(`Verified by Mia ${run}`))).toBeVisible();

    // 5. The asset's history shows the work order and its milestones.
    await mia.goto(`/assets/${asset.id}`);
    const history = mia.locator('section', {
      has: mia.getByRole('heading', { name: 'Maintenance history' }),
    });
    await expect(history.getByRole('link', { name: number })).toHaveCount(3);
    await expect(history.getByText('verified', { exact: true })).toBeVisible();
    await expect(history.getByText('completed', { exact: true })).toBeVisible();
    await expect(history.getByText('Seal replaced, no drips.')).toBeVisible();
    await expect(history.getByText('created (Corrective)')).toBeVisible();
  } finally {
    await mia.context().close();
  }
});
