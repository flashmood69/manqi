import { expect, type Page, test } from '@playwright/test';

/** Collects console errors and CSP violations, which must stay empty. */
function watchForErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

test('the app shell loads with the navigation for the device', async ({ page, isMobile }) => {
  const errors = watchForErrors(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();

  const sidebar = page.getByRole('navigation', { name: 'Main navigation' });
  const phoneBar = page.getByRole('navigation', { name: 'Quick navigation' });
  if (isMobile) {
    await expect(phoneBar).toBeVisible();
    await expect(sidebar).toBeHidden();
    await expect(phoneBar.getByRole('link')).toHaveText([
      'My work',
      'Scan QR',
      'Requests',
      'Assets',
    ]);
  } else {
    await expect(sidebar).toBeVisible();
    await expect(phoneBar).toBeHidden();
    await expect(sidebar.getByRole('link')).toHaveCount(9);
  }
  expect(errors).toEqual([]);
});

test('navigates between sections', async ({ page, isMobile }) => {
  const errors = watchForErrors(page);
  await page.goto('/');
  if (isMobile) {
    await page.getByRole('button', { name: 'More' }).click();
    const sheet = page.getByRole('dialog', { name: 'All sections' });
    await sheet.getByRole('link', { name: 'Parts' }).click();
    await expect(sheet).toBeHidden();
  } else {
    await page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('link', { name: 'Parts' })
      .click();
  }
  await expect(page).toHaveURL('/parts');
  await expect(page.getByRole('heading', { level: 1, name: 'Parts' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a deep link survives a reload, with the state in its address', async ({ page }) => {
  await page.goto('/assets?view=tree');
  await page.reload();
  await expect(page).toHaveURL('/assets?view=tree');
  await expect(page.getByRole('heading', { level: 1, name: 'Assets' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tree' })).toHaveAttribute('aria-pressed', 'true');
});

test('unknown pages show "Page not found"', async ({ page }) => {
  await page.goto('/no/such/page');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await page.getByRole('link', { name: 'Go to the dashboard' }).click();
  await expect(page).toHaveURL('/');
});

test('the server reports itself ready', async ({ request }) => {
  const res = await request.get('/health/ready');
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({
    status: 'ready',
    checks: { database: { status: 'ok' }, scheduler: { status: 'ok' } },
  });
});
