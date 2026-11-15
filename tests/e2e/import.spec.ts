import { expect, test } from '@playwright/test';

test('an admin imports sites from CSV: a bad row is reported, the fixed file imports', async ({
  page,
}, testInfo) => {
  // Codes unique per project and run (the e2e database survives local re-runs).
  const run = `${testInfo.project.name
    .split('-')
    .map((w) => w[0])
    .join('')
    .toUpperCase()}${Date.now() % 1_000_000}`;
  const good = `IMP-${run}-A`;
  const fixedLater = `IMP-${run}-B`;

  await page.goto('/admin/sites');
  // The export is a usable template.
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^sites-\d{8}T\d{6}Z\.csv$/);

  await page.getByRole('button', { name: 'Import CSV' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import sites from CSV' });
  const file = (text: string) => ({
    name: 'sites.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(text),
  });

  // Semicolons, as Excel writes them in many European locales; one bad time zone.
  await dialog
    .getByLabel('CSV file')
    .setInputFiles(
      file(
        `code;name;time_zone\n${good};Plant ${good};UTC\n${fixedLater};Plant ${fixedLater};Mars/Olympus\n`,
      ),
    );
  await dialog.getByRole('button', { name: 'Check file' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    '1 problem: fix the file and check it again. Nothing was written.',
  );
  await expect(dialog.getByRole('row', { name: /3 time_zone/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();

  await dialog
    .getByLabel('CSV file')
    .setInputFiles(
      file(
        `code;name;time_zone\n${good};Plant ${good};UTC\n${fixedLater};Plant ${fixedLater};Europe/Rome\n`,
      ),
    );
  await dialog.getByRole('button', { name: 'Check file' }).click();
  await expect(
    dialog.getByText('2 new, 0 changed, 0 unchanged. The file is valid. Import it now?'),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('Imported: 2 new, 0 changed, 0 unchanged.');
  await dialog.getByRole('button', { name: 'Done' }).click();

  await expect(page.getByRole('row', { name: new RegExp(good) })).toContainText('UTC');
  await expect(page.getByRole('row', { name: new RegExp(fixedLater) })).toContainText(
    'Europe/Rome',
  );
});
