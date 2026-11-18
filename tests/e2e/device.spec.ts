// M11 device hygiene (ARCHITECTURE §9, §10; DECISIONS B-86): signing out with unsent changes
// wipes the device after a confirmation; another technician on the same device never sends
// the first one's changes; the app opens from the device when reloaded without a connection.

import { expect, type Page, test } from '@playwright/test';
import { insertTechnician, prepareFieldWork, signedInPage } from './fieldwork.ts';
import { E2E_PASSWORD } from './users.ts';

/** What ManQI's offline database holds: a work package (`meta`) and unsent changes. */
async function stored(page: Page): Promise<{ work: boolean; outbox: number }> {
  return page.evaluate(async () => {
    const names = (await indexedDB.databases()).map((d) => d.name);
    if (!names.includes('manqi')) return { work: false, outbox: 0 };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('manqi');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    if (!db.objectStoreNames.contains('outbox')) {
      db.close();
      return { work: false, outbox: 0 };
    }
    const count = (store: string) =>
      new Promise<number>((resolve) => {
        const request = db.transaction(store).objectStore(store).count();
        request.onsuccess = () => resolve(request.result);
      });
    const result = { work: (await count('meta')) > 0, outbox: await count('outbox') };
    db.close();
    return result;
  });
}

/** The sign-out button: in the sidebar, or in the "More" sheet on phones. */
function signOutButton(page: Page, project: string) {
  if (project.startsWith('mobile')) {
    return {
      click: async () => {
        await page
          .getByRole('navigation', { name: 'Quick navigation' })
          .getByRole('button', { name: 'More' })
          .click();
        await page.getByRole('button', { name: 'Sign out' }).click();
      },
    };
  }
  return page.getByRole('button', { name: 'Sign out' }).first();
}

/** Queues a note on the execute screen while offline. */
async function noteOffline(page: Page, woId: string, run: string) {
  await page.goto(`/my-work/${woId}`);
  await expect(page.getByRole('heading', { level: 1, name: `Replace seal ${run}` })).toBeVisible();
  await page.context().setOffline(true);
  await page.getByRole('button', { name: 'Done as planned.' }).click();
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByText('Note added.')).toBeVisible();
  await page.context().setOffline(false);
}

test('signing out with an unsent change asks first, then wipes the device', async ({
  page,
  browser,
}, testInfo) => {
  const { run, wo, technicianEmail } = await prepareFieldWork(page, testInfo);
  const fay = await signedInPage(browser, testInfo, technicianEmail);
  try {
    // The note cannot reach the server: its pushes are dropped.
    await fay.route('**/api/v1/sync/push', (route) => route.abort());
    await noteOffline(fay, wo.id, run);
    expect(await stored(fay)).toEqual({ work: true, outbox: 1 });

    await signOutButton(fay, testInfo.project.name).click();
    const dialog = fay.getByRole('dialog', { name: 'Sign out?' });
    await expect(dialog.getByText('1 change has not been sent yet.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Remove and sign out' }).click();
    await expect(fay).toHaveURL(/\/login/);
    expect(await stored(fay)).toEqual({ work: false, outbox: 0 });
  } finally {
    await fay.context().close();
  }
});

test('another technician on the device never sends the first one’s changes', async ({
  page,
  browser,
}, testInfo) => {
  const { run, site, wo, technicianEmail, technicianName } = await prepareFieldWork(page, testInfo);
  const benEmail = `ben-${run.toLowerCase()}@example.test`;
  await insertTechnician(benEmail, `Ben ${run}`, site.id);
  const fay = await signedInPage(browser, testInfo, technicianEmail);
  try {
    // Fay's note cannot reach the server before she leaves the device.
    await fay.route('**/api/v1/sync/push', (route) => route.abort());
    await noteOffline(fay, wo.id, run);

    // Ben signs in on the same browser without Fay signing out.
    const signIn = await fay.context().request.post('/api/v1/auth/login', {
      headers: { origin: new URL(testInfo.project.use.baseURL ?? 'http://localhost:3210').origin },
      data: { email: benEmail, password: E2E_PASSWORD },
    });
    expect(signIn.status()).toBe(200);
    await fay.goto('/my-work');
    await expect(
      fay.getByRole('heading', { name: 'Changes of another user on this device' }),
    ).toBeVisible();
    await expect(fay.getByText(`1 change of ${technicianName}`)).toBeVisible();

    // Ben signs out: Fay's change stays for her.
    await fay.getByRole('button', { name: 'Sign out' }).click();
    await expect(fay).toHaveURL(/\/login/);
    expect(await stored(fay)).toEqual({ work: true, outbox: 1 });
    const events = (await (
      await page.request.get(`/api/v1/work-orders/${wo.id}/events`)
    ).json()) as { event_type: string }[];
    expect(events.filter((e) => e.event_type === 'note')).toEqual([]);
  } finally {
    await fay.context().close();
  }
});

test('reloaded without a connection, My work opens from the device', async ({
  page,
  browser,
}, testInfo) => {
  const { run, technicianEmail } = await prepareFieldWork(page, testInfo);
  const fay = await signedInPage(browser, testInfo, technicianEmail, { serviceWorkers: 'allow' });
  try {
    await fay.goto('/my-work');
    await expect(fay.getByRole('link', { name: new RegExp(`Replace seal ${run}`) })).toBeVisible();
    // The app shell is cached by the service worker (B-76).
    await fay.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await fay.context().setOffline(true);
    await fay.reload();
    await expect(fay.getByRole('link', { name: new RegExp(`Replace seal ${run}`) })).toBeVisible();
    await expect(fay.getByRole('link', { name: /^Sync: offline/ }).first()).toBeVisible();
  } finally {
    await fay.context().close();
  }
});
