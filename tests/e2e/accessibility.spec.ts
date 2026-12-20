// Accessibility of every main screen (DECISIONS B-13, B-108): axe against WCAG 2.2 AA, as the
// admin who sees every section, on records created here. The technician screens are checked in
// more depth (dialogs, phone sizes) by mobile.spec.ts (B-80).

import { expect, type Page, test } from '@playwright/test';
import { newId } from '../../src/shared/ids.ts';
import { expectAccessible } from './a11y.ts';

type Ids = {
  site: string;
  asset: string;
  workOrder: string;
  part: string;
  request: string;
};

async function seed(page: Page, run: string): Promise<Ids> {
  const headers = { origin: new URL(page.url()).origin };
  const post = async (url: string, data: Record<string, unknown>) => {
    const res = await page.request.post(url, { headers, data: { op_id: newId(), ...data } });
    expect(res.status(), `${url}: ${await res.text()}`).toBe(201);
    return (await res.json()) as { id: string };
  };
  const site = await post('/api/v1/sites', {
    code: `A11Y${run}`,
    name: `Access plant ${run}`,
    time_zone: 'Europe/Rome',
  });
  const unit = await post('/api/v1/lookups', { category: 'unit', code: `U${run}`, label: 'piece' });
  const category = await post('/api/v1/lookups', {
    category: 'work_category',
    code: `C${run}`,
    label: `Mechanical ${run}`,
  });
  const asset = await post('/api/v1/assets', {
    site_id: site.id,
    kind: 'equipment',
    code: `MIX-${run}`,
    name: `Mixer ${run}`,
  });
  const workOrder = await post('/api/v1/work-orders', {
    site_id: site.id,
    asset_id: asset.id,
    title: `Replace mixer seal ${run}`,
  });
  const part = await post('/api/v1/parts', {
    code: `SEAL-${run}`,
    name: 'Seal kit',
    unit_id: unit.id,
  });
  const request = await post('/api/v1/work-requests', {
    site_id: site.id,
    asset_id: asset.id,
    category_id: category.id,
    description: 'The mixer drips oil under the gearbox.',
  });
  return {
    site: site.id,
    asset: asset.id,
    workOrder: workOrder.id,
    part: part.id,
    request: request.id,
  };
}

test('every main screen passes axe (WCAG 2.2 AA)', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'phone sizes: mobile.spec.ts');
  test.setTimeout(180_000);
  await page.goto('/');
  const run = Date.now().toString(36).toUpperCase();
  const ids = await seed(page, run);

  const screens: [string, string][] = [
    ['Dashboard', '/'],
    ['Work orders', '/work-orders'],
    ['Work order detail', `/work-orders/${ids.workOrder}`],
    ['Requests', '/requests'],
    ['Request detail', `/requests/${ids.request}`],
    ['New request', '/requests/new'],
    ['Assets', '/assets'],
    ['Asset detail', `/assets/${ids.asset}`],
    ['Preventive maintenance', '/pm'],
    ['PM templates', '/pm/templates'],
    ['Parts', '/parts'],
    ['Part detail', `/parts/${ids.part}`],
    ['Low stock', '/parts/low-stock'],
    ['Alerts', '/alerts'],
    ['Reports', '/reports'],
    ['Notifications', '/notifications'],
    ['My work', '/my-work'],
    ['Scan', '/scan'],
    ['Sync', '/sync'],
    ['Admin', '/admin'],
    ['Users', '/admin/users'],
    ['Sites', '/admin/sites'],
    ['Lookups', '/admin/lookups'],
    ['Asset types', '/admin/asset-types'],
    ['API keys', '/admin/api-keys'],
    ['Request routing', '/admin/routing'],
    ['Audit log', '/admin/audit'],
    ['System', '/admin/system'],
    ['Single sign-on', '/admin/sso'],
    ['Technician permissions', '/admin/permissions'],
    ['Not found', '/no-such-page'],
  ];
  const failures: string[] = [];
  for (const [what, path] of screens) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('main').first()).toBeVisible();
    try {
      await expectAccessible(page, `${what} (${path})`);
    } catch (error) {
      failures.push(
        String((error as Error).message)
          .split('\n')
          .slice(0, 40)
          .join('\n'),
      );
    }
  }
  expect(failures, failures.join('\n\n')).toEqual([]);
});

test('the create and review dialogs pass axe', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'phone sizes: mobile.spec.ts');
  test.setTimeout(180_000);
  await page.goto('/');
  const run = Date.now().toString(36).toUpperCase();
  const ids = await seed(page, run);

  // A dialog is checked on its own: the page behind it is dimmed on purpose (B-80).
  const dialogs: [string, string][] = [
    ['/work-orders', 'New work order'],
    ['/assets', 'Add asset'],
    ['/parts', 'Add part'],
    ['/pm', 'Add schedule'],
    ['/pm/templates', 'Add template'],
    ['/admin/users', 'Add user'],
    ['/admin/sites', 'Add site'],
    ['/admin/lookups', 'Add entry'],
    ['/admin/asset-types', 'Add asset type'],
    ['/admin/api-keys', 'Create key'],
    [`/requests/${ids.request}`, 'Convert to work order'],
    [`/requests/${ids.request}`, 'Reject'],
  ];
  const failures: string[] = [];
  for (const [path, button] of dialogs) {
    await page.goto(path);
    await page.getByRole('button', { name: button, exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    try {
      await expectAccessible(page, `${button} (${path})`, '[role="dialog"]');
    } catch (error) {
      failures.push(String((error as Error).message));
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
  expect(failures, failures.join('\n\n')).toEqual([]);
});

test('the signed-out pages pass axe', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'phone sizes: mobile.spec.ts');
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    for (const [what, path, ready] of [
      ['Sign-in', '/login', 'Sign in to ManQI'],
      ['Request portal', '/request', 'Report a problem'],
      ['Unknown status link', '/r/not-a-real-token', ''],
    ] as const) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      if (ready) await expect(page.getByRole('heading', { name: ready }).first()).toBeVisible();
      await expectAccessible(page, `${what} (${path})`);
    }
  } finally {
    await context.close();
  }
});
