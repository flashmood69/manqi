// CSV imports (PRD PLT-04, DECISIONS B-10, B-26): a dry run reports every problem and writes
// nothing; applying writes all rows in one transaction or nothing at all.

import { z } from 'zod';

/** Largest CSV text accepted (characters ≈ bytes for ASCII). */
export const IMPORT_MAX_CHARS = 5 * 1024 * 1024;
/** Most data rows in one file (the header row not counted). */
export const IMPORT_MAX_ROWS = 5000;

export const importRequestSchema = z.object({
  /** The file's text, read by the browser. Comma or semicolon separated, BOM allowed. */
  csv: z.string().max(IMPORT_MAX_CHARS, `must be at most ${IMPORT_MAX_CHARS} characters`),
  dry_run: z.boolean(),
});
export type ImportRequest = z.infer<typeof importRequestSchema>;

export type ImportRowError = {
  /** CSV record number as a spreadsheet shows it: the header is row 1. */
  row: number;
  /** The column, or null for problems with the whole row or file. */
  column: string | null;
  message: string;
};

export type ImportAction = 'create' | 'update' | 'unchanged';

export type ImportReport = {
  dry_run: boolean;
  /** True when the rows were written (never in a dry run or with errors). */
  applied: boolean;
  /** Data rows read from the file. */
  rows: number;
  errors: ImportRowError[];
  plan: Record<ImportAction, number>;
};

/** Users import result: the temporary password of each new user, shown once (B-26). */
export type UsersImportReport = ImportReport & {
  passwords: Array<{ email: string; temporary_password: string }>;
};
