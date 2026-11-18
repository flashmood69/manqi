// M10 "Done when" (IMPLEMENTATION_PLAN.md; PRD MOB-05, MOB-07, NFR-12; DECISIONS B-13, B-77,
// B-80): the technician screens pass axe (WCAG 2.2 AA) in every project; at phone size they
// fit the screen, their targets are at least 44 px and the action bar is within thumb reach;
// and a timed run of the representative completion is recorded in the report.

import { expect, type Locator, type Page, test } from '@playwright/test';
import { expectAccessible } from './a11y.ts';
import { type FieldWork, photoFile, prepareFieldWork, signedInPage } from './fieldwork.ts';

/** B-77: main buttons and fields are at least this tall and wide (WCAG 2.2 AA asks for 24 px). */
const MIN_TARGET_PX = 44;

/**
 * Interactive elements of `scope` smaller than MIN_TARGET_PX, by their name. Fails when fewer than
 * `atLeast` targets were measured, so a selector that matches nothing cannot pass.
 */
async function smallTargets(scope: Locator, atLeast: number): Promise<string[]> {
  const { found, measured } = await scope.evaluate((root, min) => {
    const found: string[] = [];
    let measured = 0;
    const targets = root.querySelectorAll<HTMLElement>(
      'button, a[href], select, textarea, input:not([type="file"]):not([type="hidden"]), label:has(input[type="file"])',
    );
    for (const el of targets) {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      // Invisible or visually hidden (sr-only) elements are not touch targets.
      if (box.width <= 1 || box.height <= 1 || style.visibility === 'hidden') continue;
      measured += 1;
      if (box.width < min || box.height < min) {
        const name = el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName;
        found.push(`${name.slice(0, 40)} (${Math.round(box.width)}×${Math.round(box.height)})`);
      }
    }
    return { found, measured };
  }, MIN_TARGET_PX);
  expect(measured, 'touch targets measured').toBeGreaterThanOrEqual(atLeast);
  return found;
}

async function noSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'page wider than the screen').toBeLessThanOrEqual(0);
}

test('the technician screens pass axe (WCAG 2.2 AA)', async ({ page, browser }, testInfo) => {
  const work = await prepareFieldWork(page, testInfo);
  const fay = await signedInPage(browser, testInfo, work.technicianEmail);
  try {
    await fay.goto('/my-work');
    await expect(
      fay.getByRole('link', { name: new RegExp(`Replace seal ${work.run}`) }),
    ).toBeVisible();
    await expectAccessible(fay, 'My work');

    await fay.getByRole('link', { name: new RegExp(`Replace seal ${work.run}`) }).click();
    await expect(fay.getByRole('heading', { level: 1 })).toHaveText(`Replace seal ${work.run}`);
    await expectAccessible(fay, 'the execute screen');

    const bar = fay.getByRole('toolbar', { name: 'Work order actions' });
    await bar.getByRole('button', { name: 'Start' }).click();
    await expect(bar.getByRole('button', { name: 'Put on hold' })).toBeVisible();

    await fay.getByRole('button', { name: 'Other…' }).click();
    await fay.getByRole('button', { name: 'Use part' }).click();
    await expect(fay.getByLabel('Search')).toBeVisible();
    await expectAccessible(fay, 'the parts picker and the minutes field');
    await fay.getByRole('button', { name: new RegExp(`SEAL-${work.run}`) }).click();
    await expect(fay.getByRole('button', { name: 'One more' })).toBeVisible();
    await expectAccessible(fay, 'the quantity stepper');

    // A photo whose upload fails: its row with preview, reason, Retry and Discard.
    await fay.route('**/api/v1/files/*', (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'x', details: {} } }),
          })
        : route.fallback(),
    );
    await fay.getByLabel('Take photo').setInputFiles({
      name: 'seal.png',
      mimeType: 'image/png',
      buffer: await photoFile(fay, '#3366cc'),
    });
    await expect(fay.getByRole('button', { name: 'Retry Photo 1' })).toBeVisible();
    await expectAccessible(fay, 'a failed photo');

    await bar.getByRole('button', { name: 'Put on hold' }).click();
    const hold = fay.getByRole('dialog', { name: new RegExp(`Put on hold: ${work.number}`) });
    await expect(hold).toBeVisible();
    // Dialogs are checked on their own: the dimmed page behind them was checked above.
    await expectAccessible(fay, 'the hold dialog', '[role="dialog"]');
    await hold.getByRole('button', { name: 'Cancel' }).click();

    await fay.getByRole('button', { name: 'OK: Check the seal', exact: true }).click();
    await bar.getByRole('button', { name: 'Complete' }).click();
    const complete = fay.getByRole('dialog', { name: `Complete: ${work.number}` });
    await expect(complete).toBeVisible();
    await expectAccessible(fay, 'the completion dialog', '[role="dialog"]');
    await complete.getByRole('button', { name: 'Cancel' }).click();

    // The scan page: camera refused, then a wrong code typed.
    await fay.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
    });
    await fay.goto('/scan');
    await expect(fay.getByRole('button', { name: 'Try again' })).toBeVisible();
    await fay.getByLabel('Asset code').fill('not a code');
    await fay.getByRole('button', { name: 'Open' }).click();
    await expect(fay.getByText(/Enter the asset code as printed/)).toBeVisible();
    await expectAccessible(fay, 'the scan page');

    if (testInfo.project.use.isMobile) {
      // The "More" sheet with the account area and, on iPhone, the install guidance.
      await fay.getByRole('button', { name: 'More' }).click();
      await expect(fay.getByRole('dialog', { name: 'All sections' })).toBeVisible();
      await expectAccessible(fay, 'the More sheet', '[role="dialog"]');
    }
  } finally {
    await fay.context().close();
  }
});

test.describe('at phone size', () => {
  test.beforeEach(({ isMobile }) => {
    test.skip(!isMobile, 'Phone projects only.');
  });

  test('the execute screen fits, has large targets and the actions within thumb reach', async ({
    page,
    browser,
  }, testInfo) => {
    const work = await prepareFieldWork(page, testInfo);
    const fay = await signedInPage(browser, testInfo, work.technicianEmail);
    try {
      await fay.goto('/my-work');
      await expect(
        fay.getByRole('link', { name: new RegExp(`Replace seal ${work.run}`) }),
      ).toBeVisible();
      await noSidewaysScroll(fay);
      expect(await smallTargets(fay.getByRole('main'), 1), 'small targets on My work').toEqual([]);

      await fay.goto(`/my-work/${work.wo.id}`);
      const bar = fay.getByRole('toolbar', { name: 'Work order actions' });
      await bar.getByRole('button', { name: 'Start' }).click();
      await expect(bar.getByRole('button', { name: 'Complete' })).toBeVisible();
      await fay.getByRole('button', { name: 'Other…' }).click();
      await fay.getByRole('button', { name: 'Use part' }).click();
      await fay.getByRole('button', { name: new RegExp(`SEAL-${work.run}`) }).click();
      await noSidewaysScroll(fay);
      expect(
        await smallTargets(fay.getByRole('main'), 25),
        'small targets on the execute screen',
      ).toEqual([]);

      // The action bar: fully on screen, in the lower third, above the phone navigation.
      const viewport = fay.viewportSize();
      if (!viewport) throw new Error('no viewport');
      const barBox = await bar.boundingBox();
      const navBox = await fay.getByRole('navigation', { name: 'Quick navigation' }).boundingBox();
      if (!barBox || !navBox) throw new Error('action bar or phone navigation not shown');
      expect(barBox.y).toBeGreaterThanOrEqual(viewport.height * (2 / 3));
      expect(barBox.y + barBox.height).toBeLessThanOrEqual(navBox.y + 1);
      // It stays there while the page scrolls.
      await fay.getByText('Full details').scrollIntoViewIfNeeded();
      expect((await bar.boundingBox())?.y).toBeCloseTo(barBox.y, 0);

      await fay.goto('/scan');
      await expect(fay.getByLabel('Asset code')).toBeVisible();
      await noSidewaysScroll(fay);
      expect(
        await smallTargets(fay.getByRole('main'), 2),
        'small targets on the scan page',
      ).toEqual([]);
    } finally {
      await fay.context().close();
    }
  });

  test('timed run of the representative completion (MOB-07)', async ({
    page,
    browser,
  }, testInfo) => {
    const work: FieldWork = await prepareFieldWork(page, testInfo);
    const fay = await signedInPage(browser, testInfo, work.technicianEmail);
    const photo = await photoFile(fay, '#2f855a');
    let taps = 0;
    const tap = async (target: Locator) => {
      taps += 1;
      await target.click();
    };
    try {
      // From opening "My work" to the completed work order: open, start, one checklist result,
      // a photo, one-tap labor, a quick note, complete with the failure codes (corrective work,
      // B-52; labor is required by default, B-04).
      const started = Date.now();
      await fay.goto('/my-work');
      await tap(fay.getByRole('link', { name: new RegExp(`Replace seal ${work.run}`) }));
      const bar = fay.getByRole('toolbar', { name: 'Work order actions' });
      await tap(bar.getByRole('button', { name: 'Start' }));
      await expect(bar.getByRole('button', { name: 'Complete' })).toBeVisible();
      await tap(fay.getByRole('button', { name: 'OK: Check the seal', exact: true }));
      await expect(fay.getByText('Required steps done: 1 of 1')).toBeVisible();
      taps += 1; // Take photo, then the camera's shutter (the file chooser stands in for both).
      await fay.getByLabel('Take photo').setInputFiles({
        name: 'seal.png',
        mimeType: 'image/png',
        buffer: photo,
      });
      taps += 1;
      await tap(fay.getByRole('button', { name: /^Since start/ }));
      await expect(fay.getByText(/^Logged /)).toBeVisible();
      await tap(fay.getByRole('button', { name: 'Done as planned.' }));
      await tap(fay.getByRole('button', { name: 'Add note' }));
      await expect(fay.getByText('Note added.')).toBeVisible();
      await expect(
        fay.getByRole('img', { name: new RegExp(`^Photo by ${work.technicianName}`) }),
      ).toBeVisible();
      await tap(bar.getByRole('button', { name: 'Complete' }));
      const complete = fay.getByRole('dialog', { name: `Complete: ${work.number}` });
      for (const [field, label] of [
        ['Problem', 'Leak'],
        ['Cause', 'Wear'],
        ['Remedy', 'Replaced'],
      ] as const) {
        taps += 2; // open the list, pick the code
        await complete.getByLabel(field).selectOption({ label: `${label} ${work.run}` });
      }
      await tap(complete.getByRole('button', { name: 'Complete' }));
      await expect(fay.getByText(new RegExp(`^Completed by ${work.technicianName}`))).toBeVisible();
      const seconds = (Date.now() - started) / 1000;

      const result = {
        project: testInfo.project.name,
        device: testInfo.project.use.userAgent ?? 'desktop',
        network: 'local (no throttling)',
        seconds: Math.round(seconds * 10) / 10,
        taps,
        typed_characters: 0,
        note: 'System time only (screen loads, upload, saves); no human reading or aiming the camera.',
      };
      await testInfo.attach('mob-07-timing', {
        body: JSON.stringify(result, null, 2),
        contentType: 'application/json',
      });
      process.stdout.write(`MOB-07 timed run: ${JSON.stringify(result)}
`);
      expect(seconds, 'sanity limit: the system alone must stay far below 60 s').toBeLessThan(60);
    } finally {
      await fay.context().close();
    }
  });
});
