// M11 offline operation (ARCHITECTURE §10, PRD MOB-02, MOB-03, NFR-02; DECISIONS B-83): a
// technician completes assigned work with no connection — status steps, a checklist result, a
// note, labor, a photo — and everything reaches the server once, in order, when the connection
// is back; and changes refused because the work was cancelled meanwhile show under "Needs
// attention" (B-85); a push whose answer is lost is recorded once; unsent work survives a reload
// without a connection. No scenario loses a note or a photo.

import { expect, type Page, test } from '@playwright/test';
import { expectAccessible } from './a11y.ts';
import { photoFile, prepareFieldWork, signedInPage } from './fieldwork.ts';

test('work completed while offline reaches the server once the connection is back', async ({
  page,
  browser,
}, testInfo) => {
  const { run, wo, number, technicianEmail } = await prepareFieldWork(page, testInfo);
  const fay = await signedInPage(browser, testInfo, technicianEmail);
  const serverWo = async () =>
    (await (await page.request.get(`/api/v1/work-orders/${wo.id}`)).json()) as { status: string };
  try {
    // Online once: the work package is stored on the device.
    await fay.goto(`/my-work/${wo.id}`);
    await expect(fay.getByRole('heading', { level: 1, name: `Replace seal ${run}` })).toBeVisible();

    await fay.context().setOffline(true);
    const bar = fay.getByRole('toolbar', { name: 'Work order actions' });
    await bar.getByRole('button', { name: 'Start' }).click();
    await expect(bar.getByRole('button', { name: 'Put on hold' })).toBeVisible();
    await fay.getByRole('button', { name: 'OK: Check the seal', exact: true }).click();
    await expect(fay.getByText('Required steps done: 1 of 1')).toBeVisible();
    await fay.getByRole('button', { name: 'Done as planned.' }).click();
    await fay.getByRole('button', { name: 'Add note' }).click();
    await expect(fay.getByText('Note added.')).toBeVisible();
    await fay.getByRole('button', { name: 'Log 30 min' }).click();
    await expect(fay.getByText('Total: 30 min')).toBeVisible();
    await fay.getByLabel('Take photo').setInputFiles({
      name: 'seal.png',
      mimeType: 'image/png',
      buffer: await photoFile(fay, '#3366cc'),
    });
    await expect(fay.getByText('Waiting to sync')).toBeVisible();

    await bar.getByRole('button', { name: 'Complete' }).click();
    const complete = fay.getByRole('dialog', { name: `Complete: ${number}` });
    await complete.getByLabel('Problem').selectOption({ label: `Leak ${run}` });
    await complete.getByLabel('Cause').selectOption({ label: `Wear ${run}` });
    await complete.getByLabel('Remedy').selectOption({ label: `Replaced ${run}` });
    await complete.getByRole('button', { name: 'Complete' }).click();
    await expect(fay.getByText(/Completed by/)).toBeVisible();

    // Nothing has reached the server yet.
    expect((await serverWo()).status).toBe('open');

    await fay.context().setOffline(false);
    await expect.poll(async () => (await serverWo()).status, { timeout: 20_000 }).toBe('completed');

    // Each change once, in the order it was made.
    const events = (await (
      await page.request.get(`/api/v1/work-orders/${wo.id}/events`)
    ).json()) as { event_type: string; to_status: string | null }[];
    expect(
      events.map((e) => (e.event_type === 'status_change' ? e.to_status : e.event_type)),
    ).toEqual(['in_progress', 'checklist_result', 'note', 'labor', 'photo', 'completed']);
  } finally {
    await fay.context().close();
  }
});

test('a work order cancelled while the technician was offline: the changes need attention', async ({
  page,
  browser,
}, testInfo) => {
  const { run, wo, technicianEmail } = await prepareFieldWork(page, testInfo);
  const fay = await signedInPage(browser, testInfo, technicianEmail);
  const origin = new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin;
  try {
    await fay.goto(`/my-work/${wo.id}`);
    await expect(fay.getByRole('heading', { level: 1, name: `Replace seal ${run}` })).toBeVisible();

    await fay.context().setOffline(true);
    await fay.getByRole('button', { name: 'Done as planned.' }).click();
    await fay.getByRole('button', { name: 'Add note' }).click();
    await expect(fay.getByText('Note added.')).toBeVisible();

    // Meanwhile a manager cancels the work.
    const cancel = await page.request.post(`/api/v1/work-orders/${wo.id}/transition`, {
      headers: { origin },
      data: { op_id: crypto.randomUUID(), transition: 'cancel', reason: 'Asset replaced.' },
    });
    expect(cancel.status(), await cancel.text()).toBe(200);

    await fay.context().setOffline(false);
    const indicator = fay.getByRole('link', { name: 'Sync: 1 change needs attention' });
    await expect(indicator.first()).toBeVisible({ timeout: 20_000 });
    await indicator.first().click();
    await expect(fay).toHaveURL('/sync');
    const item = fay.getByRole('list', { name: 'Needs attention' }).getByRole('listitem');
    await expect(item.getByText('Note: Done as planned.')).toBeVisible();
    await expect(item.getByText('Why: The work order was closed or cancelled.')).toBeVisible();
    await expect(item.getByText('Work order now: Cancelled')).toBeVisible();
    await expectAccessible(fay, 'the Sync page with a change that needs attention');

    await item.getByRole('button', { name: 'Copy: Note: Done as planned.' }).click();
    // Copied, or the hint to select the text where the browser allows no clipboard.
    await expect(item.getByRole('status')).toBeVisible();

    await item.getByRole('button', { name: 'Discard: Note: Done as planned.' }).click();
    const confirm = fay.getByRole('dialog', { name: 'Discard this change?' });
    await expectAccessible(fay, 'the discard confirmation', '[role="dialog"]');
    await confirm.getByRole('button', { name: 'Discard' }).click();
    await expect(fay.getByText('Nothing needs attention.')).toBeVisible();
    await expect(fay.getByRole('link', { name: 'Sync: everything saved' }).first()).toBeVisible();
  } finally {
    await fay.context().close();
  }
});

/** The server's timeline of a work order, by entry type. */
async function timeline(page: Page, woId: string): Promise<string[]> {
  const events = (await (await page.request.get(`/api/v1/work-orders/${woId}/events`)).json()) as {
    event_type: string;
    to_status: string | null;
  }[];
  return events.map((e) => (e.event_type === 'status_change' ? (e.to_status ?? '') : e.event_type));
}

test('a push whose answer is lost is sent again and recorded once (duplicate)', async ({
  page,
  browser,
}, testInfo) => {
  const { run, wo, technicianEmail } = await prepareFieldWork(page, testInfo);
  const fay = await signedInPage(browser, testInfo, technicianEmail);
  try {
    // The first push reaches the server, but its answer never reaches the device.
    let lose = true;
    await fay.route('**/api/v1/sync/push', async (route) => {
      if (!lose) return route.fallback();
      lose = false;
      await route.fetch();
      await route.abort();
    });
    const answers: string[] = [];
    fay.on('response', async (response) => {
      if (!response.url().endsWith('/api/v1/sync/push')) return;
      const body = (await response.json()) as { results: { result: string }[] };
      answers.push(...body.results.map((r) => r.result));
    });
    await fay.goto(`/my-work/${wo.id}`);
    await expect(fay.getByRole('heading', { level: 1, name: `Replace seal ${run}` })).toBeVisible();
    await fay.getByRole('button', { name: 'Done as planned.' }).click();
    await fay.getByRole('button', { name: 'Add note' }).click();
    await expect(fay.getByText('Note added.')).toBeVisible();

    // The engine tries again (after 5 s); the server knows the op and answers duplicate.
    await expect(fay.getByRole('link', { name: 'Sync: everything saved' }).first()).toBeVisible({
      timeout: 20_000,
    });
    expect(answers).toEqual(['duplicate']);
    expect(await timeline(page, wo.id)).toEqual(['note']);
  } finally {
    await fay.context().close();
  }
});

test('unsent work survives reloading the app without a connection, then syncs once', async ({
  page,
  browser,
}, testInfo) => {
  const { run, wo, technicianEmail } = await prepareFieldWork(page, testInfo);
  const fay = await signedInPage(browser, testInfo, technicianEmail, { serviceWorkers: 'allow' });
  try {
    await fay.goto(`/my-work/${wo.id}`);
    await expect(fay.getByRole('heading', { level: 1, name: `Replace seal ${run}` })).toBeVisible();
    // The app shell is cached by the service worker (B-76), so it loads without a network.
    await fay.waitForFunction(() => navigator.serviceWorker.controller !== null);

    await fay.context().setOffline(true);
    await fay.getByRole('button', { name: 'Done as planned.' }).click();
    await fay.getByRole('button', { name: 'Add note' }).click();
    await expect(fay.getByText('Note added.')).toBeVisible();
    await fay.getByLabel('Take photo').setInputFiles({
      name: 'seal.png',
      mimeType: 'image/png',
      buffer: await photoFile(fay, '#3366cc'),
    });
    await expect(fay.getByText('Waiting to sync')).toBeVisible();

    // The app is closed and opened again, still offline: the changes are still there.
    await fay.reload();
    await expect(fay.getByRole('heading', { level: 1, name: `Replace seal ${run}` })).toBeVisible();
    await expect(fay.getByText('Waiting to sync')).toBeVisible();
    await expect(
      fay.getByRole('link', { name: 'Sync: offline · 2 changes waiting' }).first(),
    ).toBeVisible();
    expect(await timeline(page, wo.id)).toEqual([]);

    await fay.context().setOffline(false);
    await expect.poll(() => timeline(page, wo.id), { timeout: 20_000 }).toEqual(['note', 'photo']);
    await expect(fay.getByRole('link', { name: 'Sync: everything saved' }).first()).toBeVisible();
  } finally {
    await fay.context().close();
  }
});
