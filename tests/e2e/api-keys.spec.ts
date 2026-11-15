import { expect, test } from '@playwright/test';

test('an admin creates an API key, sees it once, and revokes it', async ({ page }, testInfo) => {
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}-${Date.now() % 1_000_000}`;
  // A site for the key (the e2e database survives local re-runs).
  const site = await page.request.post('/api/v1/sites', {
    headers: { origin: new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin },
    data: { op_id: crypto.randomUUID(), code: `K-${run}`, name: `Keys ${run}`, time_zone: 'UTC' },
  });
  expect(site.status()).toBe(201);
  const keyName = `Gateway ${run}`;

  await page.goto('/admin/api-keys');
  await page.getByRole('button', { name: 'Create key' }).click();
  const dialog = page.getByRole('dialog', { name: 'New API key' });
  await dialog.getByLabel('Name', { exact: true }).fill(keyName);
  await dialog.getByLabel(`K-${run} · Keys ${run}`).check();
  await dialog.getByRole('button', { name: 'Create key' }).click();

  const secretDialog = page.getByRole('dialog', { name: `Key for ${keyName}` });
  const secret = (await secretDialog.getByRole('status', { name: 'Key' }).textContent()) ?? '';
  expect(secret).toMatch(/^mq_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
  await secretDialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText(secret)).toHaveCount(0);

  const prefix = secret.split('_')[1];
  const row = page.getByRole('row', { name: new RegExp(keyName) });
  await expect(row).toContainText(`mq_${prefix}_…`);
  await expect(row).toContainText('Never');

  // After a reload the key is not shown anywhere.
  await page.reload();
  await expect(page.getByText(secret)).toHaveCount(0);

  await page.getByRole('button', { name: `Revoke ${keyName}` }).click();
  await page
    .getByRole('dialog', { name: `Revoke ${keyName}?` })
    .getByRole('button', { name: 'Revoke' })
    .click();
  await expect(page.getByRole('row', { name: new RegExp(keyName) })).toHaveCount(0);
  await page.getByLabel('Show revoked').check();
  await expect(page.getByRole('row', { name: new RegExp(keyName) })).toContainText('Revoked');
});
