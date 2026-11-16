// CSV import framework (PRD PLT-04, DECISIONS B-10, B-26). An importer describes its columns,
// one zod schema per row, a natural key, and how to plan and write rows against the database.
// The framework parses the file, maps columns, validates rows and reports every problem with
// its row number. Planning always runs inside one transaction, after the importer locks its
// tables, so a dry run and the real import judge rows the same way; applying writes everything
// in that same transaction, or nothing when any row has an error.

import type { Transaction } from 'kysely';
import type { z } from 'zod';
import { CsvError, parseCsv } from '../../shared/csv.ts';
import { AppError } from '../../shared/errors.ts';
import type { SessionUser } from '../../shared/schemas/auth.ts';
import {
  IMPORT_MAX_ROWS,
  type ImportAction,
  type ImportReport,
  type ImportRowError,
} from '../../shared/schemas/import.ts';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';

export type ImportContext = { db: Db; now: Date; user: SessionUser };

/** A data row that passed its own schema. `row` is its CSV record number (header = 1). */
export type ParsedRow<Row> = { row: number; data: Row };

/** The importer's verdict for one row. */
export type PlannedRow<Row, Extra> =
  | { row: number; data: Row; action: ImportAction; extra: Extra }
  | { row: number; errors: ImportRowError[] };

export type Importer<Row, Extra, Result> = {
  /** Lower-case column names. Required columns must be present; optional may be missing. */
  required: readonly string[];
  optional: readonly string[];
  /** Validates one row given as `{ column: text }` (missing optional columns are ''). */
  rowSchema: z.ZodType<Row, Record<string, string>>;
  /** The natural key (e.g. a code or an email); a key twice in one file is an error. */
  key: (row: Row) => string;
  keyColumn: string;
  /** Locks the tables the import reads and writes, for the rest of the transaction. */
  lock: (trx: Transaction<Database>) => Promise<void>;
  /** Checks the rows against the database and decides create / update / unchanged. */
  plan: (
    trx: Transaction<Database>,
    ctx: ImportContext,
    rows: ParsedRow<Row>[],
  ) => Promise<PlannedRow<Row, Extra>[]>;
  /** Writes the rows (with their audit events); only called when no row has an error. */
  apply: (
    trx: Transaction<Database>,
    ctx: ImportContext,
    rows: Array<{ row: number; data: Row; action: ImportAction; extra: Extra }>,
  ) => Promise<Result>;
};

/**
 * The file's column names (lower-case). The import needs them because a left-out column keeps
 * stored values while an empty cell clears them; a file that does not parse has none (the
 * framework reports why).
 */
export function headerColumns(csv: string): Set<string> {
  try {
    const [header = []] = parseCsv(csv);
    return new Set(header.map((h) => h.trim().toLowerCase()));
  } catch {
    return new Set();
  }
}

/** The rows of the file as `{ column: text }`, or file-level errors. */
export function readCsv(
  text: string,
  columns: { required: readonly string[]; optional: readonly string[] },
): { rows: Array<{ row: number; values: Record<string, string> }>; errors: ImportRowError[] } {
  let records: string[][];
  try {
    records = parseCsv(text);
  } catch (err) {
    if (err instanceof CsvError) {
      return {
        rows: [],
        errors: [
          { row: err.line, column: null, message: `the file is not valid CSV: ${err.message}` },
        ],
      };
    }
    throw err;
  }
  const [header, ...data] = records;
  if (!header || header.every((h) => h.trim() === '')) {
    return { rows: [], errors: [{ row: 1, column: null, message: 'the file is empty' }] };
  }

  const names = header.map((h) => h.trim().toLowerCase());
  const known = new Set([...columns.required, ...columns.optional]);
  const errors: ImportRowError[] = [];
  names.forEach((name, i) => {
    if (!known.has(name)) {
      errors.push({ row: 1, column: name || `#${i + 1}`, message: 'unknown column' });
    } else if (names.indexOf(name) !== i) {
      errors.push({ row: 1, column: name, message: 'the column appears twice' });
    }
  });
  for (const name of columns.required) {
    if (!names.includes(name))
      errors.push({ row: 1, column: name, message: 'required column is missing' });
  }
  if (data.length === 0)
    errors.push({ row: 1, column: null, message: 'the file has no data rows' });
  if (data.length > IMPORT_MAX_ROWS) {
    errors.push({
      row: 1,
      column: null,
      message: `the file has ${data.length} data rows; at most ${IMPORT_MAX_ROWS} are allowed`,
    });
  }
  if (errors.length > 0) return { rows: [], errors };

  const rows = data.map((cells, i) => {
    const row = i + 2;
    const values: Record<string, string> = {};
    for (const name of [...columns.required, ...columns.optional]) values[name] = '';
    names.forEach((name, j) => {
      values[name] = cells[j] ?? '';
    });
    if (cells.length > names.length && cells.slice(names.length).some((c) => c.trim() !== '')) {
      errors.push({ row, column: null, message: 'the row has more cells than the header' });
    }
    return { row, values };
  });
  return { rows, errors };
}

/**
 * Runs an import: a dry run returns the report; a real run writes everything and returns the
 * report plus the importer's result, or throws 422 IMPORT_INVALID (with the report) and writes
 * nothing when any row is invalid.
 */
export async function runImport<Row, Extra, Result>(
  ctx: ImportContext,
  importer: Importer<Row, Extra, Result>,
  input: { csv: string; dry_run: boolean },
): Promise<{ report: ImportReport; result: Result | null }> {
  const read = readCsv(input.csv, importer);
  const errors: ImportRowError[] = [...read.errors];
  const valid: ParsedRow<Row>[] = [];
  const firstRowOfKey = new Map<string, number>();

  for (const { row, values } of read.rows) {
    if (errors.some((e) => e.row === row)) continue;
    const parsed = importer.rowSchema.safeParse(values);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        errors.push({ row, column: String(issue.path[0] ?? '') || null, message: issue.message });
      }
      continue;
    }
    const key = importer.key(parsed.data);
    const earlier = firstRowOfKey.get(key);
    if (earlier !== undefined) {
      errors.push({
        row,
        column: importer.keyColumn,
        message: `the same ${importer.keyColumn} as row ${earlier}`,
      });
      continue;
    }
    firstRowOfKey.set(key, row);
    valid.push({ row, data: parsed.data });
  }

  const plan: Record<ImportAction, number> = { create: 0, update: 0, unchanged: 0 };
  const report = (applied: boolean): ImportReport => ({
    dry_run: input.dry_run,
    applied,
    rows: read.rows.length,
    errors: [...errors].sort((a, b) => a.row - b.row),
    plan,
  });
  if (read.rows.length === 0) {
    if (!input.dry_run)
      throw new AppError('IMPORT_INVALID', 'The file cannot be imported.', {
        report: report(false),
      });
    return { report: report(false), result: null };
  }

  return ctx.db.transaction().execute(async (trx) => {
    await importer.lock(trx);
    const planned = await importer.plan(trx, ctx, valid);
    const ready: Array<{ row: number; data: Row; action: ImportAction; extra: Extra }> = [];
    for (const p of planned) {
      if ('errors' in p) errors.push(...p.errors);
      else {
        plan[p.action] += 1;
        ready.push(p);
      }
    }
    if (input.dry_run) return { report: report(false), result: null };
    if (errors.length > 0) {
      throw new AppError('IMPORT_INVALID', 'The file has invalid rows; nothing was imported.', {
        report: report(false),
      });
    }
    const result = await importer.apply(
      trx,
      ctx,
      ready.filter((r) => r.action !== 'unchanged'),
    );
    return { report: report(true), result };
  });
}
