// M11 offline operation (ARCHITECTURE §10, PRD MOB-02, MOB-03, NFR-02; DECISIONS B-83): a
// technician completes assigned work with no connection — status steps, a checklist result, a
// note, labor, a photo — and everything reaches the server once, in order, when the connection
// is back. The full list of offline scenarios is the M11 tests task.

import { expect, test } from '@playwright/test';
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
