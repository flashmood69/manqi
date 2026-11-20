// M3 "Done when" (IMPLEMENTATION_PLAN.md): create site → import assets CSV → scan URL opens the
// asset; cross-site access denied (PRD AST-01, AST-04, PLT-04; DECISIONS B-28, B-29, B-37).

import { expect, test } from '@playwright/test';
import { createDb } from '../../src/server/db/connection.ts';
import { hashPassword } from '../../src/server/modules/auth/service.ts';
import { newId } from '../../src/shared/ids.ts';
import { databaseUrl } from '../helpers/testDatabase.ts';
import { E2E_PASSWORD } from './users.ts';

/** A manager of `siteId` only, inserted like auth.setup.ts inserts the e2e users. */
async function insertManager(email: string, siteId: string): Promise<void> {
  const db = createDb({ databaseUrl: databaseUrl('manqi_e2e'), onPoolError: () => undefined });
  try {
    const id = newId();
    const now = new Date();
    await db
      .insertInto('users')
      .values({
        id,
        email,
        name: 'E2E other-site manager',
        role: 'manager',
        password_hash: await hashPassword(E2E_PASSWORD),
        created_at: now,
        updated_at: now,
      })
      .execute();
    await db
      .insertInto('user_sites')
      .values({ user_id: id, site_id: siteId, created_at: now })
      .execute();
  } finally {
    await db.destroy();
  }
}

test('create a site, import assets from CSV, open the asset from its label; other sites are denied', async ({
  page,
  browser,
}, testInfo) => {
  // Codes unique per project and run: the e2e database survives local re-runs.
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}${Date.now() % 1_000_000}`;
  const site = `S${run}`;
  const hall = `E2E-${run}-HALL`;
  const pump = `E2E-${run}-PUMP`;

  // 1. The admin creates a site.
  await page.goto('/admin/sites');
  await page.getByRole('button', { name: 'Add site' }).click();
  const siteDialog = page.getByRole('dialog', { name: 'New site' });
  await siteDialog.getByLabel('Code').fill(site);
  await siteDialog.getByLabel('Name').fill(`E2E plant ${run}`);
  await siteDialog.getByLabel('Time zone').fill('Europe/Rome');
  await siteDialog.getByRole('button', { name: 'Save' }).click();
  await expect(siteDialog).toBeHidden();
  await expect(page.getByRole('row', { name: new RegExp(site) })).toBeVisible();

  // 2. … and imports its assets; the pump comes before the hall it sits in.
  await page.goto('/assets');
  // The assets row comes first; the Sensors row below it has an Import CSV of its own (B-89).
  await page.getByRole('button', { name: 'Import CSV' }).first().click();
  const importDialog = page.getByRole('dialog', { name: 'Import assets from CSV' });
  await importDialog.getByLabel('CSV file').setInputFiles({
    name: 'assets.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        'site,code,name,kind,parent,status',
        `${site},${pump},Feed pump ${run},equipment,${hall},down`,
        `${site},${hall},Hall ${run},location,,`,
      ].join('\n'),
    ),
  });
  await importDialog.getByRole('button', { name: 'Check file' }).click();
  await expect(
    importDialog.getByText('2 new, 0 changed, 0 unchanged. The file is valid. Import it now?'),
  ).toBeVisible();
  await importDialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(importDialog.getByRole('status')).toHaveText(
    'Imported: 2 new, 0 changed, 0 unchanged.',
  );
  await importDialog.getByRole('button', { name: 'Done' }).click();

  // 3. Scanning the label (any phone camera opens its URL) lands on the asset page.
  await page.goto(`/a/${pump}?k=AAAAAAAAAAAAAAAA`);
  await expect(page).toHaveURL(/\/assets\/[0-9a-f-]{36}$/);
  const assetPath = new URL(page.url()).pathname;
  await expect(page.getByRole('heading', { level: 1, name: `Feed pump ${run}` })).toBeVisible();
  await expect(page.getByText('Down', { exact: true })).toBeVisible();
  const crumbs = page.getByRole('navigation', { name: 'Location in the site' });
  await expect(crumbs.getByRole('link', { name: hall })).toBeVisible();

  // 4. A manager of another site: the label and the asset page both deny access.
  const created = await page.request.post('/api/v1/sites', {
    headers: { origin: new URL(page.url()).origin },
    data: { op_id: newId(), code: `O${run}`, name: `Other plant ${run}`, time_zone: 'UTC' },
  });
  expect(created.status()).toBe(201);
  const email = `e2e-other-${run.toLowerCase()}@example.test`;
  await insertManager(email, (await created.json()).id);

  const other = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ...(testInfo.project.use.viewport ? { viewport: testInfo.project.use.viewport } : {}),
  });
  try {
    const them = await other.newPage();
    // Signed out, a label opens the public report form (B-28); sign-in returns to the label.
    await them.goto(`/a/${pump}?k=AAAAAAAAAAAAAAAA`);
    await expect(them.getByText('This label could not be checked')).toBeVisible();
    await them.goto(`/login?next=${encodeURIComponent(`/a/${pump}?k=AAAAAAAAAAAAAAAA`)}`);
    await them.getByLabel('Email').fill(email);
    await them.getByLabel('Password').fill(E2E_PASSWORD);
    await them.getByRole('button', { name: 'Sign in' }).click();
    await expect(
      them.getByRole('heading', { level: 1, name: 'You do not have access to this asset' }),
    ).toBeVisible();

    await them.goto(assetPath);
    await expect(them.getByRole('heading', { level: 1, name: 'Asset not found' })).toBeVisible();
    // Hiding is not the control: the API refuses too.
    const res = await them.request.get(`/api/v1${assetPath}`);
    expect(res.status()).toBe(404);
  } finally {
    await other.close();
  }
});
