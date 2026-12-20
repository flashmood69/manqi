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

test('the web app ships its third-party notices (B-111)', async ({ request }) => {
  const res = await request.get('/third-party-notices.txt');
  expect(res.status()).toBe(200);
  const text = await res.text();
  expect(text).toContain('THIRD-PARTY NOTICES');
  expect(text).toMatch(/^- react \d+\.\d+\.\d+ \(MIT; server and web app\)$/m);
});

test('the server reports itself ready', async ({ request }) => {
  const res = await request.get('/health/ready');
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({
    status: 'ready',
    checks: { database: { status: 'ok' }, scheduler: { status: 'ok' } },
  });
});

test('the app is installable: manifest, icons and theme color', async ({ page, request }) => {
  await page.goto('/');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(href).toBe('/manifest.webmanifest');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#ffffff');

  const res = await request.get('/manifest.webmanifest');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/manifest+json');
  const manifest = (await res.json()) as {
    name: string;
    start_url: string;
    scope: string;
    display: string;
    icons: Array<{ src: string; sizes: string; purpose: string }>;
  };
  expect(manifest).toMatchObject({
    name: 'ManQI',
    start_url: '/',
    scope: '/',
    display: 'standalone',
  });
  expect(manifest.icons.map((icon) => `${icon.sizes} ${icon.purpose}`)).toEqual([
    '192x192 any',
    '512x512 any',
    '512x512 maskable',
  ]);
  const apple = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  for (const src of [...manifest.icons.map((icon) => icon.src), apple ?? '']) {
    const icon = await request.get(src);
    expect(icon.status(), src).toBe(200);
    expect(icon.headers()['content-type']).toBe('image/png');
  }
});

test('the service worker caches the app shell, which opens without a network', async ({
  page,
  context,
}) => {
  const errors = watchForErrors(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  // Installed and controlling the page (it claims open pages when it activates).
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const cached = await page.evaluate(async () => {
    const names = await caches.keys();
    const shell = names.find((name) => name.startsWith('manqi-shell-'));
    const keys = shell ? await (await caches.open(shell)).keys() : [];
    return keys.map((r) => new URL(r.url).pathname);
  });
  expect(cached).toContain('/index.html');
  expect(cached).toContain('/manifest.webmanifest');
  expect(cached.some((path) => path.startsWith('/assets/'))).toBe(true);
  expect(cached.some((path) => path.startsWith('/api/'))).toBe(false);

  await context.setOffline(true);
  try {
    // A deep link: the worker answers with the cached index.html and the app starts from the
    // device as the stored user (B-86); this online-only page reports that it cannot load.
    await page.goto('/work-orders');
    await expect(page.getByRole('heading', { level: 1, name: 'Work orders' })).toBeVisible();
    await expect(page.getByRole('alert').first()).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Work orders' })).toBeVisible();
  // Only the API calls that failed while offline may have logged errors (Chromium and WebKit word
  // them differently).
  expect(
    errors.filter(
      (e) => !e.includes('Failed to load resource') && !e.includes('due to access control checks'),
    ),
  ).toEqual([]);
});
