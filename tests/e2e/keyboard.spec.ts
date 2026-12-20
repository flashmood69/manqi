// Keyboard pass (DECISIONS B-13, B-108): signing in, the skip link, every stop of the shell and
// a list page showing a visible focus indicator, a dialog keeping focus and giving it back, and a
// work order created without the mouse. Desktop only: phones are used by touch (B-80).

import { expect, type Page, test } from '@playwright/test';
import { newId } from '../../src/shared/ids.ts';
import { E2E_PASSWORD, E2E_PROJECT_USERS } from './users.ts';

type Focused = {
  tag: string;
  name: string;
  visible: boolean;
  indicator: boolean;
  inDialog: boolean;
  inMain: boolean;
};

/** What has the focus now, and whether a sighted keyboard user can see where it is. */
function focused(page: Page): Promise<Focused> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) {
      return {
        tag: 'body',
        name: '',
        visible: false,
        indicator: false,
        inDialog: false,
        inMain: false,
      };
    }
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const outline = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0;
    const ring = style.boxShadow !== 'none' && style.boxShadow !== '';
    const label =
      el.getAttribute('aria-label') ??
      (el.id ? document.querySelector(`label[for="${el.id}"]`)?.textContent : null) ??
      el.textContent ??
      '';
    return {
      tag: el.tagName.toLowerCase(),
      name: label.trim().replace(/\s+/g, ' ').slice(0, 60),
      visible: box.width > 0 && box.height > 0,
      indicator: outline || ring,
      inDialog: el.closest('[role="dialog"]') !== null,
      inMain: el.closest('main') !== null,
    };
  });
}

/** Presses Tab until the focus is on an element named `name`; fails after `max` presses. */
async function tabTo(page: Page, name: string, max = 60): Promise<void> {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    if ((await focused(page)).name === name) return;
  }
  throw new Error(`"${name}" not reached with ${max} presses of Tab`);
}

test('the app can be used with the keyboard alone', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'phones are used by touch (B-80)');
  const user = E2E_PROJECT_USERS.find((u) => u.project === testInfo.project.name);
  if (!user) throw new Error('no e2e user for this project');
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  try {
    // Sign in: Tab to the fields, type, Enter.
    await page.goto('/login');
    await tabTo(page, 'Email');
    await page.keyboard.type(user.email);
    await page.keyboard.press('Tab');
    await page.keyboard.type(E2E_PASSWORD);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('main h1').first()).toBeVisible();
    // Two sites, so the work-order form asks for one.
    for (const n of [1, 2]) {
      const code = `KB${n}${Date.now().toString(36).toUpperCase()}`;
      const site = await page.request.post('/api/v1/sites', {
        headers: { origin: new URL(page.url()).origin },
        data: { op_id: newId(), code, name: `Keyboard plant ${code}`, time_zone: 'UTC' },
      });
      expect(site.status()).toBe(201);
    }

    // The first stop is the skip link, shown while focused; it leads into the page's content.
    await page.goto('/work-orders');
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.keyboard.press('Tab');
    const skip = await focused(page);
    expect(skip).toMatchObject({ tag: 'a', name: 'Skip to content', visible: true });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    expect((await focused(page)).inMain, 'Tab after the skip link').toBe(true);

    // Every stop of the shell and the list page can be seen.
    await page.goto('/work-orders');
    await expect(page.locator('main h1').first()).toBeVisible();
    const hidden: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < 45; i += 1) {
      await page.keyboard.press('Tab');
      const f = await focused(page);
      if (f.tag === 'body') break;
      seen.add(f.name);
      if (!f.visible || !f.indicator) hidden.push(`${f.tag} "${f.name}"`);
    }
    expect(hidden, 'focused elements without a visible focus indicator').toEqual([]);
    expect([...seen]).toEqual(expect.arrayContaining(['Work orders', 'Assets', 'New work order']));

    // A dialog keeps the focus inside, and Escape gives it back to the button that opened it.
    await page.goto('/work-orders');
    await tabTo(page, 'New work order');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    for (let i = 0; i < 25; i += 1) {
      expect((await focused(page)).inDialog, `focus inside the dialog after ${i} Tabs`).toBe(true);
      await page.keyboard.press('Tab');
    }
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    expect((await focused(page)).name).toBe('New work order');

    // A work order created without the mouse.
    const title = `Keyboard-made work order ${Date.now().toString(36)}`;
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Shift+Tab'); // back to the start of the form, whatever has focus
    await tabTo(page, 'Site');
    await page.keyboard.press('ArrowDown'); // the first site
    await tabTo(page, 'Title');
    await page.keyboard.type(title);
    await tabTo(page, 'Save');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/work-orders\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: new RegExp(title) })).toBeVisible();
  } finally {
    await context.close();
  }
});
