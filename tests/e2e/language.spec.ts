// The UI in Italian (PRD NFR-17, DECISIONS B-114): chosen on the sign-in page and in the
// account, kept for a start without a connection, and every main screen passes axe (WCAG 2.2
// AA) and fits the width of the screen with the longer Italian texts.

import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { LOCALES } from '../../src/shared/i18n/locales.ts';
import { expectAccessible } from './a11y.ts';
import { prepareFieldWork, signedInPage } from './fieldwork.ts';

function text(locale: string, key: string): string {
  const file = `src/shared/i18n/${locale}.json`;
  return (JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>)[key] ?? '';
}

test('the sign-in page can be read in Italian', async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto('/login');
    await page.getByLabel('Language').selectOption({ label: 'Italiano' });
    await expect(page.getByRole('heading', { name: 'Accedi a ManQI' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'it');
    await expectAccessible(page, 'the Italian sign-in page');
    // Kept on this device.
    await page.goto('/request');
    await expect(page.getByRole('heading', { name: 'Segnala un problema' })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a technician chooses Italian, which also opens without a connection', async ({
  page,
  browser,
}, testInfo) => {
  const { run, technicianEmail } = await prepareFieldWork(page, testInfo);
  const fay = await signedInPage(browser, testInfo, technicianEmail, { serviceWorkers: 'allow' });
  try {
    await fay.goto('/my-work');
    await fay.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    const more = fay.getByRole('button', { name: 'More' });
    if (await more.isVisible()) await more.click();
    await fay.getByLabel('Language').locator('visible=true').selectOption({ label: 'Italiano' });
    await expect(fay.getByRole('heading', { level: 1, name: 'I miei lavori' })).toBeVisible();
    await expect(fay.getByText(`Replace seal ${run}`)).toBeVisible();
    await expectAccessible(fay, 'My work in Italian');

    await fay.context().setOffline(true);
    await fay.reload();
    await expect(fay.getByRole('heading', { level: 1, name: 'I miei lavori' })).toBeVisible();
    await fay.getByRole('link', { name: new RegExp(`Replace seal ${run}`) }).click();
    await expect(fay.getByRole('button', { name: 'Inizia', exact: true })).toBeVisible();
    await expect(fay.locator('html')).toHaveAttribute('lang', 'it');
  } finally {
    await fay.context().close();
  }
});

for (const locale of LOCALES) {
  test(`the language choice stays inside the account area (${locale})`, async ({
    browser,
  }, testInfo) => {
    const { baseURL: _, ...device } = testInfo.project.use;
    const context = await browser.newContext({ ...device, locale });
    try {
      const page = await context.newPage();
      await page.goto('/');
      const label = text(locale, 'language.label');
      const more = page.getByRole('button', { name: text(locale, 'nav.more'), exact: true });
      await expect(page.locator('main')).toBeVisible();
      const isPhone = await more.isVisible();
      if (isPhone) {
        // The labels of the bottom bar stay in their fifth of the screen.
        for (const item of await page.locator('nav.fixed a, nav.fixed button').all()) {
          const [box, content] = await item.evaluate((el) => [el.clientWidth, el.scrollWidth]);
          expect(content, (await item.textContent()) ?? '').toBeLessThanOrEqual(box ?? 0);
        }
        await more.click();
      }
      const area = isPhone ? page.getByRole('dialog') : page.locator('aside');
      const picker = area.getByLabel(label);
      await picker.scrollIntoViewIfNeeded();
      const [outer, inner] = [await area.boundingBox(), await picker.boundingBox()];
      if (!outer || !inner) throw new Error('not visible');
      expect(inner.x).toBeGreaterThanOrEqual(outer.x);
      expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
      // Wide enough for its longest option, with the arrow.
      const needed = await picker.evaluate((select: HTMLSelectElement) => {
        const copy = select.cloneNode(true) as HTMLSelectElement;
        copy.style.cssText = 'position:absolute;width:auto;flex:none';
        document.body.append(copy);
        const width = copy.getBoundingClientRect().width;
        copy.remove();
        return width;
      });
      expect(inner.width).toBeGreaterThanOrEqual(needed);
      await testInfo.attach('account area', {
        body: await area.screenshot(),
        contentType: 'image/png',
      });
    } finally {
      await context.close();
    }
  });
}

const SCREENS = [
  ['/', '/work-orders', '/requests', '/requests/new', '/assets', '/pm', '/pm/templates'],
  ['/parts', '/parts/low-stock', '/alerts', '/reports', '/notifications', '/my-work', '/sync'],
  ['/admin', '/admin/users', '/admin/sites', '/admin/lookups', '/admin/asset-types'],
  ['/admin/api-keys', '/admin/routing', '/admin/audit', '/admin/permissions', '/admin/sso'],
  ['/admin/system', '/scan', '/change-password', '/no-such-page'],
];

// The shared admin has no language of their own, so the browser's applies. English is checked
// by accessibility.spec.ts; axe runs on one translation, the width of the texts on all.
for (const locale of LOCALES.filter((l) => l !== 'en')) {
  test.describe(`with a browser in ${locale}`, () => {
    test.use({ locale });

    for (const [i, paths] of SCREENS.entries()) {
      test(`main screens fit, part ${i + 1}`, async ({ page }) => {
        test.setTimeout(90_000);
        for (const path of paths) {
          await page.goto(path);
          await page.waitForLoadState('networkidle');
          await expect(page.locator('main').first()).toBeVisible();
          await expect(page.locator('html')).toHaveAttribute('lang', locale);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect.soft(overflow, `${path} is wider than the screen`).toBeLessThanOrEqual(0);
          if (locale === 'it') await expectAccessible(page, `${path} in Italian`);
        }
      });
    }
  });
}
