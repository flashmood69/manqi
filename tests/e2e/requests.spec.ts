// M4 "Done when" (IMPLEMENTATION_PLAN.md): scan a signed label → public request with a category →
// the routed manager converts it → assigns it → the technician sees it in "my work"; an unsigned
// or forged label is refused when the site does not take reports without a label
// (PRD WO-01, WO-06, WO-11, WO-12; DECISIONS B-02, B-05, B-27, B-28, B-30, B-45, B-46).

import { type Browser, expect, type TestInfo, test } from '@playwright/test';
import { createDb } from '../../src/server/db/connection.ts';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { qrSecret } from '../../src/server/qr/secret.ts';
import { labelToken } from '../../src/server/qr/token.ts';
import { newId } from '../../src/shared/ids.ts';
import { databaseUrl } from '../helpers/testDatabase.ts';
import { E2E_PASSWORD } from './users.ts';

/** A user of `role` with `siteId`, inserted like auth.setup.ts inserts the e2e users. */
async function insertUser(
  email: string,
  name: string,
  role: 'manager' | 'technician',
  siteId: string,
): Promise<string> {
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
        role,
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

/** The `?k=` token printed on the asset's label (DECISIONS B-28). */
async function labelTokenOf(assetId: string): Promise<string> {
  const db = createDb({ databaseUrl: databaseUrl('manqi_e2e'), onPoolError: () => undefined });
  try {
    return labelToken(await qrSecret(db, new Date()), assetId);
  } finally {
    await db.destroy();
  }
}

/**
 * A new browser context. `forwardedFor` makes the portal's per-address rate limit this
 * context's own: the e2e server trusts the loopback address as a proxy (scripts/e2e-server.ts).
 */
async function context(browser: Browser, testInfo: TestInfo, forwardedFor: string) {
  return browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { 'x-forwarded-for': forwardedFor },
    ...(testInfo.project.use.viewport ? { viewport: testInfo.project.use.viewport } : {}),
  });
}

test('a scanned label becomes a request, routed, converted, assigned and in my work', async ({
  page,
  browser,
}, testInfo) => {
  // Codes unique per project and run: the e2e database survives local re-runs.
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}${Date.now() % 1_000_000}`;
  const address = (n: number) => `198.51.${Date.now() % 250}.${(n + run.length * 7) % 250}`;
  const origin = {
    origin: new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin,
  };

  // 1. The admin prepares a site that takes portal reports (not without a label), a work
  //    category, an asset, and routes the category to the facility manager.
  const site = await page.request.post('/api/v1/sites', {
    headers: origin,
    data: { op_id: newId(), code: `R${run}`, name: `Request plant ${run}`, time_zone: 'UTC' },
  });
  expect(site.status()).toBe(201);
  const siteId = (await site.json()).id as string;
  const enabled = await page.request.patch(`/api/v1/sites/${siteId}`, {
    headers: origin,
    data: { version: 1, is_portal_enabled: true },
  });
  expect(enabled.status()).toBe(200);
  const category = await page.request.post('/api/v1/lookups', {
    headers: origin,
    data: { op_id: newId(), category: 'work_category', code: `W${run}`, label: `Plumbing ${run}` },
  });
  expect(category.status()).toBe(201);
  const categoryId = (await category.json()).id as string;
  const asset = await page.request.post('/api/v1/assets', {
    headers: origin,
    data: {
      op_id: newId(),
      site_id: siteId,
      kind: 'equipment',
      code: `PUMP-${run}`,
      name: `Feed pump ${run}`,
    },
  });
  expect(asset.status()).toBe(201);
  const assetId = (await asset.json()).id as string;

  const managerEmail = `e2e-fay-${run.toLowerCase()}@example.test`;
  const technicianEmail = `e2e-tom-${run.toLowerCase()}@example.test`;
  const managerId = await insertUser(managerEmail, `Fay ${run}`, 'manager', siteId);
  await insertUser(technicianEmail, `Tom ${run}`, 'technician', siteId);
  const routed = await page.request.put(`/api/v1/sites/${siteId}/request-routes/${categoryId}`, {
    headers: origin,
    data: { user_ids: [managerId] },
  });
  expect(routed.status()).toBe(200);
  const k = await labelTokenOf(assetId);

  // 2. A visitor without an account scans the label and reports the problem.
  const visitor = await context(browser, testInfo, address(1));
  let reference: string;
  try {
    const phone = await visitor.newPage();
    await phone.goto(`/a/PUMP-${run}?k=${k}`);
    await expect(phone.getByText(`Feed pump ${run}`)).toBeVisible();
    await phone.getByLabel('What kind of problem?').selectOption({ label: `Plumbing ${run}` });
    await phone.getByLabel('What is the problem?').fill(`Water under pump ${run}\nSince Monday.`);
    await phone.getByLabel('Your name').fill('Pat Visitor');
    await phone.getByRole('button', { name: 'Send report' }).click();
    await expect(phone.getByText('Thank you. Your report was sent.')).toBeVisible();
    const sent = (await phone.getByText(/Your reference is RQ-\d+/).textContent()) ?? '';
    reference = /RQ-\d+/.exec(sent)?.[0] ?? '';
    expect(reference).not.toBe('');

    // 3. A forged label is not accepted: the site takes no reports without a label.
    await phone.goto(`/a/PUMP-${run}?k=AAAAAAAAAAAAAAAA`);
    await expect(phone.getByText('This label could not be checked')).toBeVisible();
    await expect(phone.getByText(/Reporting without a label is not available here/)).toBeVisible();
    const report = {
      op_id: newId(),
      reporter_name: 'Mallory',
      description: 'Spam',
      category_id: categoryId,
    };
    const forged = await phone.request.post('/api/v1/public/requests', {
      data: { ...report, label: { asset_id: assetId, k: 'AAAAAAAAAAAAAAAA' } },
    });
    expect(forged.status()).toBe(404);
    const unsigned = await phone.request.post('/api/v1/public/requests', {
      data: { ...report, op_id: newId(), site_id: siteId },
    });
    expect(unsigned.status()).toBe(404);
  } finally {
    await visitor.close();
  }

  // 4. The routed manager finds it under "Routed to me", converts it and assigns Tom.
  const office = await context(browser, testInfo, address(2));
  try {
    const signIn = await office.request.post('/api/v1/auth/login', {
      data: { email: managerEmail, password: E2E_PASSWORD },
    });
    expect(signIn.status()).toBe(200);
    const fay = await office.newPage();
    await fay.goto('/requests');
    await expect(fay.getByRole('tab', { name: 'Routed to me' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await fay.getByRole('link', { name: reference }).click();
    await fay.getByRole('button', { name: 'Convert to work order' }).click();
    const convert = fay.getByRole('dialog', { name: `Convert ${reference} to a work order` });
    await expect(convert.getByLabel('Work order title')).toHaveValue(`Water under pump ${run}`);
    await convert.getByRole('button', { name: 'Convert to work order' }).click();
    await expect(convert).toBeHidden();
    await fay.getByRole('link', { name: /^WO-\d+$/ }).click();
    await expect(
      fay.getByRole('heading', { level: 1, name: `Water under pump ${run}` }),
    ).toBeVisible();
    await fay.getByRole('button', { name: 'Edit' }).click();
    const edit = fay.getByRole('dialog', { name: /^Edit WO-\d+$/ });
    await edit.getByLabel('Assigned to').selectOption({ label: `Tom ${run}` });
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toBeHidden();
    await expect(fay.getByText(`Tom ${run}`)).toBeVisible();
  } finally {
    await office.close();
  }

  // 5. Tom sees it in his work.
  const field = await context(browser, testInfo, address(3));
  try {
    const signIn = await field.request.post('/api/v1/auth/login', {
      data: { email: technicianEmail, password: E2E_PASSWORD },
    });
    expect(signIn.status()).toBe(200);
    const tom = await field.newPage();
    await tom.goto('/my-work');
    await expect(
      tom.getByRole('link', { name: new RegExp(`Water under pump ${run}`) }),
    ).toBeVisible();
  } finally {
    await field.close();
  }
});
