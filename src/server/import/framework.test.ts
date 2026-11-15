import { expect, test } from 'vitest';
import { IMPORT_MAX_ROWS, importRequestSchema } from '../../shared/schemas/import.ts';
import { readCsv } from './framework.ts';

const COLUMNS = { required: ['code', 'name'], optional: ['note'] };

test('rows become { column: text }; row numbers count the header as row 1', () => {
  const { rows, errors } = readCsv('Code,NAME\nA,Alpha\nB,Bravo', COLUMNS);
  expect(errors).toEqual([]);
  expect(rows).toEqual([
    { row: 2, values: { code: 'A', name: 'Alpha', note: '' } },
    { row: 3, values: { code: 'B', name: 'Bravo', note: '' } },
  ]);
});

test('missing trailing cells are empty; extra empty cells are ignored; extra text is an error', () => {
  const { rows, errors } = readCsv('code,name,note\nA\nB,Bravo,x,,\nC,Charlie,x,surprise', COLUMNS);
  expect(rows[0]?.values).toEqual({ code: 'A', name: '', note: '' });
  expect(rows[1]?.values).toEqual({ code: 'B', name: 'Bravo', note: 'x' });
  expect(errors).toEqual([
    { row: 4, column: null, message: 'the row has more cells than the header' },
  ]);
});

test('header problems stop the import before any row', () => {
  expect(readCsv('code,extra\nA,B', COLUMNS).errors).toEqual([
    { row: 1, column: 'extra', message: 'unknown column' },
    { row: 1, column: 'name', message: 'required column is missing' },
  ]);
  expect(readCsv('code,name,code\nA,B,C', COLUMNS).errors).toEqual([
    { row: 1, column: 'code', message: 'the column appears twice' },
  ]);
  expect(readCsv('code,,name\nA,,B', COLUMNS).errors[0]).toEqual({
    row: 1,
    column: '#2',
    message: 'unknown column',
  });
});

test('empty files, header-only files, broken CSV and too many rows', () => {
  expect(readCsv('', COLUMNS).errors).toEqual([
    { row: 1, column: null, message: 'the file is empty' },
  ]);
  expect(readCsv(' , ', COLUMNS).errors[0]?.message).toBe('the file is empty');
  expect(readCsv('code,name', COLUMNS).errors).toEqual([
    { row: 1, column: null, message: 'the file has no data rows' },
  ]);
  const broken = readCsv('code,name\n"A,B', COLUMNS).errors;
  expect(broken).toHaveLength(1);
  expect(broken[0]).toMatchObject({ row: 2, column: null });
  expect(broken[0]?.message).toMatch(/^the file is not valid CSV: /);

  const big = ['code,name', ...Array.from({ length: IMPORT_MAX_ROWS + 1 }, () => 'A,B')].join('\n');
  expect(readCsv(big, COLUMNS).errors[0]?.message).toBe(
    `the file has ${IMPORT_MAX_ROWS + 1} data rows; at most ${IMPORT_MAX_ROWS} are allowed`,
  );
});

test('the request needs the text and the dry-run flag', () => {
  expect(importRequestSchema.safeParse({ csv: 'a', dry_run: true }).success).toBe(true);
  expect(importRequestSchema.safeParse({ csv: 'a' }).success).toBe(false);
  expect(importRequestSchema.safeParse({ dry_run: false }).success).toBe(false);
});
