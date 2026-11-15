import { expect, test } from '@playwright/test';

test('an admin changes a site and finds the change in the audit log', async ({
  page,
}, testInfo) => {
  // A site of its own (the e2e database survives local re-runs).
  const code = `AU-${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}-${Date.now() % 1_000_000}`;
  const created = await page.request.post('/api/v1/sites', {
    headers: { origin: new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin },
    data: { op_id: crypto.randomUUID(), code, name: `Audit ${code}`, time_zone: 'UTC' },
  });
  expect(created.status()).toBe(201);

  await page.goto('/admin/sites');
  await page.getByRole('button', { name: `Edit ${code}` }).click();
  const dialog = page.getByRole('dialog', { name: `Edit site ${code}` });
  await dialog.getByLabel('Name').fill(`Audit ${code} renamed`);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  await page.goto('/admin/audit');
  await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
  await page.getByLabel('Action').fill('site.update');
  const row = page.getByRole('row', { name: new RegExp(`${code} renamed`) });
  await expect(row).toContainText(`name: Audit ${code} → Audit ${code} renamed`);
  await expect(row).toContainText('E2E Admin');
  await expect(row).toContainText(code);
});
