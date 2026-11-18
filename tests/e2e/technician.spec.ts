// M10 technician mode (IMPLEMENTATION_PLAN.md; PRD MOB-05; DECISIONS B-77): a technician opens
// assigned work from "My work" and does it on the execute screen with taps: start, a checklist
// result, a quick note, one-tap labor, a part with the stepper, and complete. Runs at phone
// size in the mobile projects (Chromium, and WebKit on Linux/CI).

import { expect, test } from '@playwright/test';
import { photoFile, prepareFieldWork, signedInPage } from './fieldwork.ts';

test('a technician completes assigned work on the execute screen with taps', async ({
  page,
  browser,
}, testInfo) => {
  // The admin prepares a site, codes, an asset with a stocked part, a technician and the work.
  const { run, site, part, wo, number, technicianEmail } = await prepareFieldWork(page, testInfo);

  const fay = await signedInPage(browser, testInfo, technicianEmail);
  try {
    await fay.goto('/my-work');
    await fay.getByRole('link', { name: new RegExp(`Replace seal ${run}`) }).click();
    await expect(fay).toHaveURL(`/my-work/${wo.id}`);
    await expect(fay.getByRole('heading', { level: 1, name: `Replace seal ${run}` })).toBeVisible();

    const bar = fay.getByRole('toolbar', { name: 'Work order actions' });
    await bar.getByRole('button', { name: 'Start' }).click();
    await expect(bar.getByRole('button', { name: 'Put on hold' })).toBeVisible();

    await fay.getByRole('button', { name: 'OK: Check the seal', exact: true }).click();
    await expect(fay.getByText('Required steps done: 1 of 1')).toBeVisible();

    await fay.getByRole('button', { name: 'Done as planned.' }).click();
    await fay.getByRole('button', { name: 'Add note' }).click();
    await expect(fay.getByText('Note added.')).toBeVisible();

    await fay.getByRole('button', { name: 'Log 30 min' }).click();
    await expect(fay.getByText('Logged 30 min.')).toBeVisible();
    await expect(fay.getByText('Total: 30 min')).toBeVisible();

    await fay.getByRole('button', { name: 'Use part' }).click();
    await fay.getByRole('button', { name: new RegExp(`SEAL-${run}`) }).click();
    await fay.getByRole('button', { name: 'One more' }).click();
    await fay.getByRole('button', { name: 'Use', exact: true }).click();
    await expect(fay.getByText(`2 PCS${run} used`)).toBeVisible();

    // Two photos (B-83): kept on the device with their ops and shown from there (CSP img-src
    // blob:) until synced; each is uploaded before its op. The first upload fails once: the
    // sync engine retries it (after 5 s), so both are saved once, in order. Uploads are held
    // until the waiting photos have been checked, so the check does not race the sync.
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let failUpload = true;
    await fay.route('**/api/v1/files/*', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      await released;
      if (failUpload) {
        failUpload = false;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'x', details: {} } }),
        });
      } else {
        await route.fallback();
      }
    });
    await fay.getByLabel('Choose photos').setInputFiles([
      { name: 'one.png', mimeType: 'image/png', buffer: await photoFile(fay, '#3366cc') },
      { name: 'two.png', mimeType: 'image/png', buffer: await photoFile(fay, '#cc6633') },
    ]);
    const photos = fay.getByRole('img', { name: new RegExp(`^Photo by Fay ${run}`) });
    await expect(photos).toHaveCount(2);
    await expect(fay.getByText('Waiting to sync')).toHaveCount(2);
    await expect(photos.first()).toHaveAttribute('src', /^blob:/);
    expect(
      await photos
        .first()
        .evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth)),
    ).toBe(800);
    release();
    await expect(fay.getByText('Waiting to sync')).toHaveCount(0, { timeout: 20_000 });
    await expect(photos).toHaveCount(2);
    await expect(fay.getByRole('list', { name: 'Photos being added' })).toHaveCount(0);

    await bar.getByRole('button', { name: 'Complete' }).click();
    const complete = fay.getByRole('dialog', { name: `Complete: ${number}` });
    await complete.getByLabel('Problem').selectOption({ label: `Leak ${run}` });
    await complete.getByLabel('Cause').selectOption({ label: `Wear ${run}` });
    await complete.getByLabel('Remedy').selectOption({ label: `Replaced ${run}` });
    await complete.getByRole('button', { name: 'Complete' }).click();
    await expect(complete).toBeHidden();
    await expect(fay.getByText(new RegExp(`^Completed by Fay ${run}`))).toBeVisible();

    // Every tap was recorded once.
    const events = (await (
      await fay.request.get(`/api/v1/work-orders/${wo.id}/events`)
    ).json()) as { event_type: string; minutes: number | null; body: string | null }[];
    expect(events.filter((e) => e.event_type === 'labor').map((e) => e.minutes)).toEqual([30]);
    expect(events.filter((e) => e.event_type === 'photo')).toHaveLength(2);
    expect(events.filter((e) => e.event_type === 'note').map((e) => e.body)).toEqual([
      'Done as planned.',
    ]);
    const stock = (await (await fay.request.get(`/api/v1/parts/${part.id}`)).json()) as {
      stock: { site_id: string; on_hand: number }[];
    };
    expect(stock.stock.find((s) => s.site_id === site.id)?.on_hand).toBe(8);
  } finally {
    await fay.context().close();
  }
});
