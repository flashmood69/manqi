import { expect, test } from '@playwright/test';
import { E2E_PASSWORD, E2E_PROJECT_USERS } from './users.ts';

// These tests start signed out.
test.use({ storageState: { cookies: [], origins: [] } });

function projectUser(projectName: string) {
  const user = E2E_PROJECT_USERS.find((u) => u.project === projectName);
  if (!user) throw new Error(`No e2e user for project ${projectName}`);
  return user;
}

test('sign in from a deep link, then sign out', async ({ page, isMobile }, testInfo) => {
  const user = projectUser(testInfo.project.name);

  await page.goto('/assets');
  await expect(page).toHaveURL('/login?next=%2Fassets');
  await expect(page.getByRole('heading', { name: 'Sign in to ManQI' })).toBeVisible();

  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page).toHaveURL('/assets');
  await expect(page.getByRole('heading', { level: 1, name: 'Assets' })).toBeVisible();

  if (isMobile) {
    await page.getByRole('button', { name: 'More' }).click();
    await page
      .getByRole('dialog', { name: 'All sections' })
      .getByRole('button', { name: 'Sign out' })
      .click();
  } else {
    await page.getByRole('button', { name: 'Sign out' }).click();
  }
  await expect(page).toHaveURL('/login');

  // The session is really gone: protected pages redirect again.
  await page.goto('/parts');
  await expect(page).toHaveURL('/login?next=%2Fparts');
});

test('a wrong password shows an error and stays on the sign-in page', async ({
  page,
}, testInfo) => {
  // A unique email per attempt, so repeated local runs never reach the login rate limit.
  const email = `nobody-${testInfo.project.name}-${Date.now()}@example.test`;
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Email or password is wrong.');
  await expect(page).toHaveURL('/login');
});
