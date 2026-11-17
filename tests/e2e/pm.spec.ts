// M6 end to end (PRD PM-01–05; DECISIONS B-55–B-60): a manager creates a PM template with a
// required step and a monthly schedule for an asset in the browser; pm.generate turns the due
// occurrence into exactly one work order (run twice); the technician completes it; the
// schedule moves to next month, the forecast shows the next occurrence, and the compliance
// view counts the work as done on time.

import { type Browser, expect, type Page, type TestInfo, test } from '@playwright/test';
import { createDb } from '../../src/server/db/connection.ts';
import { pmGenerateJob } from '../../src/server/jobs/pm-generate.ts';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { newId } from '../../src/shared/ids.ts';
import { databaseUrl } from '../helpers/testDatabase.ts';
import { E2E_PASSWORD } from './users.ts';

function e2eDb() {
  return createDb({ databaseUrl: databaseUrl('manqi_e2e'), onPoolError: () => undefined });
}

/** A user of `role` with `siteId`, inserted like auth.setup.ts inserts the e2e users. */
async function insertUser(
  email: string,
  name: string,
  role: 'manager' | 'technician',
  siteId: string,
): Promise<string> {
  const db = e2eDb();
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

/**
 * One run of the pm.generate job, as the server's scheduler runs it every minute. Running it
 * from the test makes the timing deterministic; the server's own runs may overlap, which the
 * job must survive without duplicates.
 */
async function runPmGenerate(): Promise<void> {
  const db = e2eDb();
  const quiet = () => undefined;
  try {
    await pmGenerateJob.run({
      db,
      now: new Date(),
      log: { debug: quiet, info: quiet, warn: quiet, error: quiet },
    });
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

/** `day` plus one calendar month, clamped to the month end (B-57). */
function nextMonth(day: string): string {
  const [y = 0, m = 1, d = 1] = day.split('-').map(Number);
  const year = m === 12 ? y + 1 : y;
  const month = m === 12 ? 1 : m + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** "Nov 16, 2026", as the app formats calendar days. */
function shown(day: string): string {
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );
}

test('template and schedule in the browser, one generated WO, completed, forecast and compliance', async ({
  page,
  browser,
}, testInfo) => {
  // Names unique per project and run: the e2e database survives local re-runs.
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}${Date.now() % 1_000_000}`;
  const origin = {
    origin: new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin,
  };
  // The site runs on UTC, so "today" at the site is today in UTC.
  const today = new Date().toISOString().slice(0, 10);

  // 1. The admin prepares a site, an asset, a manager and a technician.
  const post = async (url: string, data: Record<string, unknown>) => {
    const res = await page.request.post(url, { headers: origin, data });
    expect(res.status(), `${url}: ${await res.text()}`).toBe(201);
    return (await res.json()) as { id: string };
  };
  const site = await post('/api/v1/sites', {
    op_id: newId(),
    code: `PM${run}`,
    name: `PM plant ${run}`,
    time_zone: 'UTC',
  });
  const asset = await post('/api/v1/assets', {
    op_id: newId(),
    site_id: site.id,
    kind: 'equipment',
    code: `PMP-${run}`,
    name: `Cooling pump ${run}`,
  });
  const managerEmail = `e2e-pm-mia-${run.toLowerCase()}@example.test`;
  const technicianEmail = `e2e-pm-tim-${run.toLowerCase()}@example.test`;
  await insertUser(managerEmail, `Mia ${run}`, 'manager', site.id);
  await insertUser(technicianEmail, `Tim ${run}`, 'technician', site.id);
  const templateName = `Monthly pump check ${run}`;

  const mia = await signedInPage(browser, testInfo, managerEmail);
  try {
    // 2. The manager creates the template with a required step and an estimate.
    await mia.goto('/pm/templates');
    await mia.getByRole('button', { name: 'Add template' }).click();
    const templateDialog = mia.getByRole('dialog', { name: 'New PM template' });
    await templateDialog.getByLabel('Name').fill(templateName);
    await templateDialog.getByLabel('Estimated minutes').fill('30');
    await templateDialog.getByRole('button', { name: 'Add step' }).click();
    await templateDialog.getByLabel('Step', { exact: true }).fill('Check the seal');
    await templateDialog.getByLabel('Required to complete').check();
    await templateDialog.getByRole('button', { name: 'Save' }).click();
    await expect(templateDialog).toBeHidden();
    await expect(mia.getByRole('cell', { name: templateName, exact: true })).toBeVisible();

    // 3. …and a monthly schedule for the asset, due today, assigned to the technician.
    await mia.goto(`/assets/${asset.id}`);
    // The panel is a region named by its heading (the page's own section contains it too).
    const panel = mia.getByRole('region', { name: 'Preventive maintenance' });
    await expect(panel.getByText('No PM schedules for this asset.')).toBeVisible();
    await panel.getByRole('button', { name: 'Add schedule' }).click();
    const scheduleDialog = mia.getByRole('dialog', { name: 'New PM schedule' });
    await expect(scheduleDialog.getByText(`PMP-${run}`)).toBeVisible();
    await scheduleDialog.getByLabel('Template').selectOption({ label: templateName });
    await scheduleDialog.getByLabel('First due date', { exact: true }).fill(today);
    await expect(scheduleDialog.getByRole('option', { name: `Tim ${run}` })).toBeAttached();
    await scheduleDialog.getByLabel('Assignee').selectOption({ label: `Tim ${run}` });
    await scheduleDialog.getByRole('button', { name: 'Save' }).click();
    await expect(scheduleDialog).toBeHidden();
    await expect(panel.getByText('Every month · fixed dates')).toBeVisible();
    await expect(panel.getByRole('cell', { name: shown(today), exact: true })).toBeVisible();
  } finally {
    await mia.context().close();
  }

  // 4. The job generates the occurrence once, however often it runs.
  await runPmGenerate();
  await runPmGenerate();
  const list = await page.request.get(`/api/v1/work-orders?asset_id=${asset.id}&status=open`);
  const generated = (await list.json()) as {
    items: { id: string; number: number; kind: string; title: string; due_on: string }[];
    total: number;
  };
  expect(generated.total).toBe(1);
  const wo = generated.items[0] as (typeof generated.items)[number];
  expect(wo).toMatchObject({ kind: 'preventive', title: templateName, due_on: today });
  const number = `WO-${String(wo.number).padStart(6, '0')}`;

  // 5. The technician finds it in "my work" and completes it: step result, labor, complete.
  const tim = await signedInPage(browser, testInfo, technicianEmail);
  try {
    await tim.goto('/my-work');
    await tim
      .getByRole('link', { name: new RegExp(number) })
      .first()
      .click();
    await expect(tim.getByText('Check the seal')).toBeVisible();
    await tim.getByRole('button', { name: 'Start' }).click();
    await expect(tim.getByRole('button', { name: 'Put on hold' })).toBeVisible();
    await tim.getByRole('button', { name: 'OK: Check the seal', exact: true }).click();
    await expect(tim.getByText('Required steps done: 1 of 1')).toBeVisible();
    // The execute screen (B-77): any other minutes behind "Other…".
    await tim.getByRole('button', { name: 'Other…' }).click();
    await tim.getByLabel('Minutes').fill('25');
    await tim.getByRole('button', { name: 'Log time' }).click();
    await expect(tim.getByText('Total: 25 min')).toBeVisible();
    await tim.getByRole('button', { name: 'Complete' }).click();
    const complete = tim.getByRole('dialog', { name: `Complete: ${number}` });
    // Preventive work uses the fixed PM code (B-52), not failure codes.
    await expect(complete.getByLabel('Problem')).toHaveCount(0);
    await complete.getByRole('button', { name: 'Complete' }).click();
    await expect(complete).toBeHidden();
    await expect(tim.getByText(new RegExp(`^Completed by Tim ${run}`))).toBeVisible();
  } finally {
    await tim.context().close();
  }

  // 6. A later run generates nothing new: the next occurrence is next month.
  await runPmGenerate();
  const after = await page.request.get(`/api/v1/work-orders?asset_id=${asset.id}`);
  expect(((await after.json()) as { total: number }).total).toBe(1);

  const due = nextMonth(today);
  const mia2 = await signedInPage(browser, testInfo, managerEmail);
  try {
    // The schedule list shows the next due date and no open work.
    await mia2.goto('/pm');
    const row = mia2.getByRole('row', { name: new RegExp(`PMP-${run}`) });
    await expect(row.getByText(shown(due))).toBeVisible();
    await expect(row.getByRole('link', { name: number })).toHaveCount(0);

    // 7. The forecast starts with next month's occurrence, not generated yet; today's work is
    //    done, so it is no longer listed.
    await mia2.getByRole('button', { name: 'Forecast' }).click();
    const occurrences = mia2.getByRole('listitem').filter({ hasText: `PMP-${run}` });
    const first = occurrences.first();
    await expect(first).toContainText(shown(due));
    await expect(first).toContainText('Not generated yet');
    await expect(first).toContainText('30 min');
    await expect(occurrences.filter({ hasText: shown(today) })).toHaveCount(0);
    // Every month within the 90 days: two or three occurrences.
    expect(await occurrences.count()).toBeGreaterThanOrEqual(2);

    // 8. Compliance for today: one PM work order due, completed on time.
    await mia2.getByRole('button', { name: 'Compliance' }).click();
    await mia2.getByLabel('From', { exact: true }).fill(today);
    await mia2.getByLabel('To', { exact: true }).fill(today);
    await expect(mia2.getByRole('heading', { name: 'PM compliance 100%' })).toBeVisible();
    await expect(mia2.getByText(/^1 of 1 PM work orders due in the period/)).toBeVisible();
    const done = mia2.getByRole('row', { name: new RegExp(number) });
    await expect(done.getByRole('cell', { name: 'On time' })).toBeVisible();
  } finally {
    await mia2.context().close();
  }
});
