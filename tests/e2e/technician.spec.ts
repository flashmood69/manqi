// M10 technician mode (IMPLEMENTATION_PLAN.md; PRD MOB-05; DECISIONS B-77): a technician opens
// assigned work from "My work" and does it on the execute screen with taps: start, a checklist
// result, a quick note, one-tap labor, a part with the stepper, and complete. Runs at phone
// size in the mobile projects (Chromium, and WebKit on Linux/CI).

import { type Browser, expect, type Page, type TestInfo, test } from '@playwright/test';
import { createDb } from '../../src/server/db/connection.ts';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { newId } from '../../src/shared/ids.ts';
import { databaseUrl } from '../helpers/testDatabase.ts';
import { E2E_PASSWORD } from './users.ts';

async function insertTechnician(email: string, name: string, siteId: string): Promise<string> {
  const db = createDb({ databaseUrl: databaseUrl('manqi_e2e'), onPoolError: () => undefined });
  try {
    const id = newId();
    const now = new Date();
    await db
      .insertInto('users')
      .values({
        id,
        email,
        name,
        role: 'technician',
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

/** A small photo drawn by the browser, as a camera picture stand-in. */
async function photoFile(page: Page, color: string): Promise<Buffer> {
  const dataUrl = await page.evaluate((fill) => {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    context.fillStyle = fill;
    context.fillRect(0, 0, 800, 600);
    return canvas.toDataURL('image/png');
  }, color);
  return Buffer.from(dataUrl.split(',')[1] ?? '', 'base64');
}

async function signedInPage(browser: Browser, testInfo: TestInfo, email: string): Promise<Page> {
  // The project's device (phone size, touch) with no stored session.
  const { viewport, isMobile, hasTouch, userAgent } = testInfo.project.use;
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ...(viewport ? { viewport } : {}),
    ...(isMobile !== undefined ? { isMobile } : {}),
    ...(hasTouch !== undefined ? { hasTouch } : {}),
    ...(userAgent ? { userAgent } : {}),
  });
  const signIn = await context.request.post('/api/v1/auth/login', {
    data: { email, password: E2E_PASSWORD },
  });
  expect(signIn.status()).toBe(200);
  return context.newPage();
}

test('a technician completes assigned work on the execute screen with taps', async ({
  page,
  browser,
}, testInfo) => {
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}${Date.now() % 1_000_000}`;
  const headers = {
    origin: new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin,
  };
  const send = async (method: 'post' | 'put', url: string, data: Record<string, unknown>) => {
    const res = await page.request[method](url, { headers, data });
    expect(res.ok(), `${url}: ${await res.text()}`).toBe(true);
    return (await res.json()) as { id: string; number: number };
  };

  // The admin prepares a site, codes, an asset with a stocked part, a technician and the work.
  const site = await send('post', '/api/v1/sites', {
    op_id: newId(),
    code: `T${run}`,
    name: `Field plant ${run}`,
    time_zone: 'UTC',
  });
  const lookup = (category: string, code: string, label: string) =>
    send('post', '/api/v1/lookups', {
      op_id: newId(),
      category,
      code: `${code}${run}`,
      label: `${label} ${run}`,
    });
  await lookup('failure_problem', 'LEAK', 'Leak');
  await lookup('failure_cause', 'WEAR', 'Wear');
  await lookup('failure_remedy', 'REPL', 'Replaced');
  const unit = await lookup('unit', 'PCS', 'Pieces');
  const asset = await send('post', '/api/v1/assets', {
    op_id: newId(),
    site_id: site.id,
    kind: 'equipment',
    code: `PUMP-${run}`,
    name: `Feed pump ${run}`,
  });
  const part = await send('post', '/api/v1/parts', {
    op_id: newId(),
    code: `SEAL-${run}`,
    name: `Shaft seal ${run}`,
    unit_id: unit.id,
  });
  await send('put', `/api/v1/parts/${part.id}/stock/${site.id}`, { reorder_point: null });
  await send('post', `/api/v1/parts/${part.id}/movements`, {
    op_id: newId(),
    site_id: site.id,
    movement_type: 'receive',
    quantity: 10,
  });
  await send('put', `/api/v1/assets/${asset.id}/parts/${part.id}`, { linked: true });
  const email = `e2e-fay-${run.toLowerCase()}@example.test`;
  const technicianId = await insertTechnician(email, `Fay ${run}`, site.id);
  const wo = await send('post', '/api/v1/work-orders', {
    op_id: newId(),
    site_id: site.id,
    asset_id: asset.id,
    title: `Replace seal ${run}`,
    assignee_id: technicianId,
  });
  await send('post', `/api/v1/work-orders/${wo.id}/checklist`, {
    op_id: newId(),
    label: 'Check the seal',
    is_required: true,
  });
  const number = `WO-${String(wo.number).padStart(6, '0')}`;

  const fay = await signedInPage(browser, testInfo, email);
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

    // Two photos; the first upload fails (B-79): the second is still saved, and Retry saves
    // the first once. The failed photo's preview is shown from memory (CSP img-src blob:).
    let failUpload = true;
    await fay.route('**/api/v1/files/*', async (route) => {
      if (route.request().method() === 'PUT' && failUpload) {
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
    await expect(photos).toHaveCount(1);
    const preview = fay.getByRole('img', { name: 'Photo 1', exact: true });
    await expect(preview).toHaveAttribute('src', /^blob:/);
    expect(
      await preview.evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth)),
    ).toBe(800);
    await fay.getByRole('button', { name: 'Retry Photo 1' }).click();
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
