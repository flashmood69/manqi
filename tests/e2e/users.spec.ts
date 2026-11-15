import { expect, test } from '@playwright/test';

test('admin creates a technician, who must change the temporary password; disabling signs them out', async ({
  page,
  browser,
}, testInfo) => {
  // Unique per project and run: the e2e database survives local re-runs.
  const email = `tech-${testInfo.project.name}-${Date.now()}@example.test`;
  const name = `Tech ${testInfo.project.name} ${Date.now() % 100_000}`;
  const temporary = 'temporary-pass-123';
  const own = 'my-own-password-123';

  // The admin (saved session) creates the user.
  await page.goto('/admin/users');
  await page.getByRole('button', { name: 'Add user' }).click();
  const dialog = page.getByRole('dialog', { name: 'New user' });
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByLabel('Email', { exact: true }).fill(email);
  await dialog.getByLabel('Role').selectOption('technician');
  await dialog.getByLabel('Temporary password').fill(temporary);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('Temporary password');

  // The technician signs in in another browser and is sent to change the password.
  const techContext = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    ...(testInfo.project.use.viewport ? { viewport: testInfo.project.use.viewport } : {}),
  });
  try {
    const tech = await techContext.newPage();
    await tech.goto('/login');
    await tech.getByLabel('Email').fill(email);
    await tech.getByLabel('Password').fill(temporary);
    await tech.getByRole('button', { name: 'Sign in' }).click();
    await expect(tech).toHaveURL('/change-password');
    await expect(tech.getByText(/Your password is temporary/)).toBeVisible();

    // Nothing else works until it is changed.
    await tech.goto('/assets');
    await expect(tech).toHaveURL('/change-password');

    await tech.getByLabel('Current password', { exact: true }).fill(temporary);
    await tech.getByLabel('New password', { exact: true }).fill(own);
    await tech.getByLabel('Repeat new password').fill(own);
    await tech.getByRole('button', { name: 'Change password' }).click();
    await expect(tech.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();

    // The admin disables the technician: their open session stops working at once.
    await page.reload();
    await page.getByRole('button', { name: `Disable ${name}` }).click();
    await expect(page.getByRole('row', { name: new RegExp(name) })).toHaveCount(0);

    await tech.goto('/assets');
    await expect(tech).toHaveURL('/login?next=%2Fassets');
  } finally {
    await techContext.close();
  }
});
