// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ImportReport } from '../../shared/schemas/import.ts';
import { apiError, type FakeRequest, fakeServer, json, renderApp } from '../testing.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CSV = 'code,name,time_zone\nDELTA,Delta,UTC';

function report(overrides: Partial<ImportReport> = {}): ImportReport {
  return {
    dry_run: true,
    applied: false,
    rows: 1,
    errors: [],
    plan: { create: 1, update: 0, unchanged: 0 },
    ...overrides,
  };
}

/** Sites list (empty) plus an import endpoint answered by `onImport`. */
function server(role: 'admin', onImport: (req: FakeRequest) => Response) {
  return fakeServer(role, (req) => {
    if (req.method === 'GET' && req.url.startsWith('/api/v1/sites?'))
      return json({ items: [], total: 0 });
    if (req.method === 'GET' && req.url.startsWith('/api/v1/users?'))
      return json({ items: [], total: 0 });
    if (req.method === 'POST' && req.url.endsWith('/import')) return onImport(req);
    return undefined;
  });
}

async function openImport(path: string) {
  renderApp(path);
  fireEvent.click(await screen.findByRole('button', { name: 'Import CSV' }));
  return screen.getByRole('dialog');
}

function chooseFile(dialog: HTMLElement, text: string) {
  fireEvent.change(within(dialog).getByLabelText('CSV file'), {
    target: { files: [new File([text], 'sites.csv', { type: 'text/csv' })] },
  });
}

describe('import dialog', () => {
  test('check then import: dry run first, then the real run; the list reloads', async () => {
    const requests = server('admin', (req) => {
      const body = req.body as { dry_run: boolean };
      return json(body.dry_run ? report() : report({ dry_run: false, applied: true }));
    });
    const dialog = await openImport('/admin/sites');
    expect(within(dialog).getByRole('heading', { name: 'Import sites from CSV' })).toBeTruthy();
    const importButton = within(dialog).getByRole('button', {
      name: 'Import',
    }) as HTMLButtonElement;
    expect(importButton.disabled).toBe(true);

    chooseFile(dialog, CSV);
    await vi.waitFor(() =>
      expect(
        (within(dialog).getByRole('button', { name: 'Check file' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check file' }));
    expect(
      await within(dialog).findByText(/1 new, 0 changed, 0 unchanged\. The file is valid/),
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect((await within(dialog).findByRole('status')).textContent).toBe(
      'Imported: 1 new, 0 changed, 0 unchanged.',
    );

    const imports = requests.filter((r) => r.url === '/api/v1/sites/import');
    expect(imports.map((r) => r.body)).toEqual([
      { csv: CSV, dry_run: true },
      { csv: CSV, dry_run: false },
    ]);
    const lists = requests.filter((r) => r.url.startsWith('/api/v1/sites?'));
    expect(lists.length).toBeGreaterThanOrEqual(2);
  });

  test('problems are listed by row and column, and import stays disabled', async () => {
    server('admin', () =>
      json(
        report({
          errors: [
            {
              row: 3,
              column: 'time_zone',
              message: 'must be an IANA time zone such as Europe/Rome',
            },
            { row: 1, column: null, message: 'the file is empty' },
          ],
        }),
      ),
    );
    const dialog = await openImport('/admin/sites');
    chooseFile(dialog, CSV);
    await vi.waitFor(() =>
      expect(
        (within(dialog).getByRole('button', { name: 'Check file' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check file' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      '2 problems: fix the file and check it again. Nothing was written.',
    );
    const rows = within(dialog).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      '3time_zonemust be an IANA time zone such as Europe/Rome',
      '1—the file is empty',
    ]);
    expect(
      (within(dialog).getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  test('if the data changed between check and import, the 422 report is shown', async () => {
    server('admin', (req) =>
      (req.body as { dry_run: boolean }).dry_run
        ? json(report())
        : apiError(422, 'IMPORT_INVALID', {
            report: report({
              dry_run: false,
              errors: [{ row: 2, column: 'code', message: 'gone' }],
            }),
          }),
    );
    const dialog = await openImport('/admin/sites');
    chooseFile(dialog, CSV);
    await vi.waitFor(() =>
      expect(
        (within(dialog).getByRole('button', { name: 'Check file' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check file' }));
    await within(dialog).findByText(/The file is valid/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(await within(dialog).findByText('gone')).toBeTruthy();
  });

  test('other failures show the generic message', async () => {
    server('admin', () => apiError(500, 'INTERNAL_ERROR'));
    const dialog = await openImport('/admin/sites');
    chooseFile(dialog, CSV);
    await vi.waitFor(() =>
      expect(
        (within(dialog).getByRole('button', { name: 'Check file' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check file' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Saving failed. Try again.',
    );
  });

  test('users import offers the new temporary passwords once, as a CSV download', async () => {
    const created: Blob[] = [];
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: (blob: Blob) => {
          created.push(blob);
          return 'blob:passwords';
        },
        revokeObjectURL: () => undefined,
      }),
    );
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    server('admin', (req) =>
      json(
        (req.body as { dry_run: boolean }).dry_run
          ? { ...report(), passwords: [] }
          : {
              ...report({ dry_run: false, applied: true }),
              passwords: [{ email: 'new@example.test', temporary_password: 'Abcdefgh23456789' }],
            },
      ),
    );
    const dialog = await openImport('/admin/users');
    expect(within(dialog).getByText(/sites \(site codes separated by \|/)).toBeTruthy();
    chooseFile(dialog, 'email,name,role,sites\nnew@example.test,New,technician,ALPHA');
    await vi.waitFor(() =>
      expect(
        (within(dialog).getByRole('button', { name: 'Check file' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check file' }));
    await within(dialog).findByText(/The file is valid/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Import' }));

    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Download temporary passwords' }),
    );
    expect(click).toHaveBeenCalled();
    expect(await created[0]?.text()).toBe(
      'email,temporary_password\r\nnew@example.test,Abcdefgh23456789\r\n',
    );
    click.mockRestore();
  });
});

describe('export buttons', () => {
  test('sites, users and lookups offer CSV and JSON with the current filters', async () => {
    server('admin', () => json(report()));
    renderApp('/admin/sites');
    const csv = await screen.findByRole('link', { name: 'Export CSV' });
    expect(csv.getAttribute('href')).toBe('/api/v1/sites?include_archived=false&format=csv');
    expect(screen.getByRole('link', { name: 'Export JSON' }).getAttribute('href')).toBe(
      '/api/v1/sites?include_archived=false&format=json',
    );
    cleanup();

    server('admin', () => json(report()));
    renderApp('/admin/users');
    fireEvent.change(await screen.findByLabelText('Role'), { target: { value: 'manager' } });
    const usersCsv = new URL(
      screen.getByRole('link', { name: 'Export CSV' }).getAttribute('href') ?? '',
      'http://x',
    );
    expect(usersCsv.pathname).toBe('/api/v1/users');
    expect(Object.fromEntries(usersCsv.searchParams)).toEqual({
      status: 'active',
      role: 'manager',
      format: 'csv',
    });
    cleanup();

    fakeServer('manager', () => json({ items: [], total: 0 }));
    renderApp('/admin/lookups');
    expect((await screen.findByRole('link', { name: 'Export JSON' })).getAttribute('href')).toBe(
      '/api/v1/lookups?category=criticality&include_archived=false&format=json',
    );
  });
});
