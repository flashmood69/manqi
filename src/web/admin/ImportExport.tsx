// CSV import dialog and export buttons for admin lists (PRD PLT-04, DECISIONS B-10, B-26).
// Import: choose a file → Check (dry run: problems or plan) → Import (all or nothing).
// For users, the new temporary passwords are offered once as a CSV download.

import { useState } from 'react';
import { stringifyCsv } from '../../shared/csv.ts';
import { t } from '../../shared/i18n/index.ts';
import type { ImportReport, UsersImportReport } from '../../shared/schemas/import.ts';
import { Button } from '../components/ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog.tsx';
import { Label } from '../components/ui/input.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.tsx';
import { ApiError, api } from '../lib/api.ts';
import { saveErrorMessage } from './errors.ts';

/** "Export CSV" and "Export JSON" links for `path` (a list URL with its filters). */
/** CSV and JSON downloads of a list or report; `pdf` adds its printable PDF (B-16, B-75). */
export function ExportButtons({ path, pdf = false }: { path: string; pdf?: boolean }) {
  const join = path.includes('?') ? '&' : '?';
  return (
    <div className="flex flex-wrap gap-2">
      <Button asChild variant="outline" size="sm">
        <a href={`/api/v1${path}${join}format=csv`} download>
          {t('export.csv')}
        </a>
      </Button>
      <Button asChild variant="outline" size="sm">
        <a href={`/api/v1${path}${join}format=json`} download>
          {t('export.json')}
        </a>
      </Button>
      {pdf && (
        <Button asChild variant="outline" size="sm">
          <a href={`/api/v1${path}${join}format=pdf`} download>
            {t('export.pdf')}
          </a>
        </Button>
      )}
    </div>
  );
}

type Report = ImportReport & Partial<Pick<UsersImportReport, 'passwords'>>;

export function ImportDialog({
  what,
  columns,
  endpoint,
  templatePath,
  onImported,
  onClose,
}: {
  /** Already translated, e.g. "sites". */
  what: string;
  /** Translated description of the columns. */
  columns: string;
  /** e.g. `/sites/import`. */
  endpoint: string;
  /** The list export used as a template, e.g. `/sites?include_archived=true`. */
  templatePath: string;
  onImported: () => void;
  onClose: () => void;
}) {
  const [csv, setCsv] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState<'check' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function chooseFile(file: File | undefined) {
    setReport(null);
    setError(null);
    setCsv(null);
    if (!file) return;
    try {
      setCsv(await file.text());
    } catch {
      setError(t('import.read_error'));
    }
  }

  async function run(dryRun: boolean) {
    if (csv === null) return;
    setBusy(dryRun ? 'check' : 'apply');
    setError(null);
    try {
      const result = await api<Report>(endpoint, {
        method: 'POST',
        body: { csv, dry_run: dryRun },
      });
      setReport(result);
      if (result.applied) onImported();
    } catch (err) {
      // An invalid file on import carries the same report as the check.
      const invalid =
        err instanceof ApiError && err.code === 'IMPORT_INVALID' ? err.details.report : null;
      if (invalid) setReport(invalid as Report);
      else setError(saveErrorMessage(err, t('common.error.generic')));
    } finally {
      setBusy(null);
    }
  }

  function downloadPasswords(passwords: NonNullable<Report['passwords']>) {
    const text = stringifyCsv([
      ['email', 'temporary_password'],
      ...passwords.map((p) => [p.email, p.temporary_password]),
    ]);
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'temporary-passwords.csv';
    link.click();
    URL.revokeObjectURL(url);
  }

  const counts = report?.plan ?? { create: 0, update: 0, unchanged: 0 };
  const join = templatePath.includes('?') ? '&' : '?';

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{t('import.title', { what })}</DialogTitle>
        <DialogDescription>{t('import.intro')}</DialogDescription>
        <p className="text-sm">{columns}</p>
        <a
          className="text-sm underline underline-offset-4"
          href={`/api/v1${templatePath}${join}format=csv`}
          download
        >
          {t('import.template')}
        </a>

        {!report?.applied && (
          <div className="grid gap-2">
            <Label htmlFor="import-file">{t('import.file')}</Label>
            <input
              id="import-file"
              type="file"
              accept=".csv,text/csv"
              className="text-sm"
              onChange={(e) => void chooseFile(e.target.files?.[0])}
            />
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {report && report.errors.length > 0 && (
          <div className="grid gap-2">
            <p role="alert" className="text-sm text-destructive">
              {t('import.errors', { count: report.errors.length })}
            </p>
            <div className="max-h-64 overflow-y-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('import.row')}</TableHead>
                    <TableHead>{t('import.column')}</TableHead>
                    <TableHead>{t('import.problem')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.errors.map((e, i) => (
                    // Errors have no id; their order is stable for one report.
                    // biome-ignore lint/suspicious/noArrayIndexKey: see above
                    <TableRow key={i}>
                      <TableCell>{e.row}</TableCell>
                      <TableCell className="font-mono text-xs">{e.column ?? '—'}</TableCell>
                      <TableCell>{e.message}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        {report && report.errors.length === 0 && !report.applied && (
          <p className="text-sm">
            {t('import.plan', counts)} {t('import.ready')}
          </p>
        )}

        {report?.applied && (
          <div className="grid gap-3">
            <p role="status" className="text-sm font-medium">
              {t('import.done', counts)}
            </p>
            {report.passwords && report.passwords.length > 0 && (
              <div className="grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3">
                <p className="text-sm">{t('import.passwords')}</p>
                <Button
                  variant="outline"
                  onClick={() => downloadPasswords(report.passwords ?? [])}
                  className="justify-self-start"
                >
                  {t('import.download_passwords')}
                </Button>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2">
          {report?.applied ? (
            <Button onClick={onClose}>{t('import.close')}</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="outline"
                disabled={csv === null || busy !== null}
                onClick={() => void run(true)}
              >
                {busy === 'check' ? t('import.checking') : t('import.check')}
              </Button>
              <Button
                disabled={!report || report.errors.length > 0 || busy !== null}
                onClick={() => void run(false)}
              >
                {busy === 'apply' ? t('import.applying') : t('import.apply')}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
