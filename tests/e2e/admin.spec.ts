import { expect, type Page, test } from '@playwright/test';
import { E2E_PASSWORD, E2E_PROJECT_TECHNICIANS } from './users.ts';

/** A code unique per project and run (the e2e database survives local re-runs). */
function uniqueCode(prefix: string, projectName: string): string {
  const project = projectName
    .split('-')
    .map((word) => word[0])
    .join('')
    .toUpperCase();
  return `${prefix}-${project}-${Date.now() % 1_000_000}`;
}

async function openAdmin(page: Page, isMobile: boolean) {
  await page.goto('/');
  if (isMobile) {
    await page.getByRole('button', { name: 'More' }).click();
    await page
      .getByRole('dialog', { name: 'All sections' })
      .getByRole('link', { name: 'Admin' })
      .click();
  } else {
    await page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('link', { name: 'Admin' })
      .click();
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Administration' })).toBeVisible();
}

test('an admin creates a site and a criticality entry', async ({ page, isMobile }, testInfo) => {
  const siteCode = uniqueCode('S', testInfo.project.name);
  await openAdmin(page, isMobile);

  await page.getByRole('link', { name: /^Sites/ }).click();
  await page.getByRole('button', { name: 'Add site' }).click();
  const siteDialog = page.getByRole('dialog', { name: 'New site' });
  await siteDialog.getByLabel('Code').fill(siteCode.toLowerCase());
  await siteDialog.getByLabel('Name').fill(`Plant ${siteCode}`);
  await siteDialog.getByLabel('Time zone').fill('Europe/Rome');
  await siteDialog.getByRole('button', { name: 'Save' }).click();
  await expect(siteDialog).toBeHidden();
  const row = page.getByRole('row', { name: new RegExp(siteCode) });
  await expect(row).toContainText(`Plant ${siteCode}`);
  await expect(row).toContainText('Europe/Rome');

  const critCode = uniqueCode('C', testInfo.project.name);
  await page.goto('/admin/lookups');
  await page.getByRole('button', { name: 'Add entry' }).click();
  const lookupDialog = page.getByRole('dialog', { name: 'New entry: Criticality' });
  await lookupDialog.getByLabel('Code').fill(critCode);
  await lookupDialog.getByLabel('Label').fill(`Critical ${critCode}`);
  await lookupDialog.getByRole('button', { name: 'Save' }).click();
  await expect(lookupDialog).toBeHidden();
  await expect(page.getByRole('row', { name: new RegExp(critCode) })).toBeVisible();
});

test.describe('as a technician', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('there is no Admin entry and the API refuses admin changes', async ({
    page,
    isMobile,
  }, testInfo) => {
    const tech = E2E_PROJECT_TECHNICIANS.find((u) => u.project === testInfo.project.name);
    if (!tech) throw new Error(`No technician for ${testInfo.project.name}`);

    await page.goto('/login');
    await page.getByLabel('Email').fill(tech.email);
    await page.getByLabel('Password').fill(E2E_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();

    if (isMobile) {
      await page.getByRole('button', { name: 'More' }).click();
      const sheet = page.getByRole('dialog', { name: 'All sections' });
      await expect(sheet.getByRole('link', { name: 'Parts' })).toBeVisible();
      await expect(sheet.getByRole('link', { name: 'Admin' })).toHaveCount(0);
    } else {
      const sidebar = page.getByRole('navigation', { name: 'Main navigation' });
      await expect(sidebar.getByRole('link', { name: 'Parts' })).toBeVisible();
      await expect(sidebar.getByRole('link', { name: 'Admin' })).toHaveCount(0);
    }

    // Hiding the entry is not the control: the server refuses the call itself.
    const res = await page.request.post('/api/v1/sites', {
      headers: { origin: new URL(page.url()).origin },
      data: { op_id: crypto.randomUUID(), code: 'NOPE', name: 'Nope', time_zone: 'UTC' },
    });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe('FORBIDDEN');
  });
});
