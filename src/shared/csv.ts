// CSV parse/stringify (RFC 4180), used for imports and exports (DECISIONS B-10, PRD PLT-04).
//
// - Export: comma-separated, CRLF line endings, fields quoted only when needed, optional
//   UTF-8 BOM for Excel. Text that a spreadsheet would run as a formula is prefixed with `'`
//   (OWASP "CSV injection"); pass numbers as numbers so they are never prefixed.
// - Import: comma or semicolon (auto-detected from the first line, because Excel in many
//   European locales saves with semicolons), any line ending, BOM removed, blank lines skipped.
//   Malformed input throws CsvError with line and column.

export type CsvDelimiter = ',' | ';';
export type CsvValue = string | number | boolean | Date | null | undefined;

export class CsvError extends Error {
  readonly line: number;
  readonly column: number;

  constructor(message: string, line: number, column: number) {
    super(`CSV line ${line}, column ${column}: ${message}`);
    this.name = 'CsvError';
    this.line = line;
    this.column = column;
  }
}

const BOM = '﻿';

function withoutBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text;
}

/** Semicolon if the first line has more semicolons than commas outside quotes, else comma. */
export function detectDelimiter(text: string): CsvDelimiter {
  let commas = 0;
  let semicolons = 0;
  let inQuotes = false;
  for (const char of withoutBom(text)) {
    if (char === '"') inQuotes = !inQuotes;
    else if (inQuotes) continue;
    else if (char === '\r' || char === '\n') break;
    else if (char === ',') commas++;
    else if (char === ';') semicolons++;
  }
  return semicolons > commas ? ';' : ',';
}

export function parseCsv(
  text: string,
  options: { delimiter?: CsvDelimiter | 'auto' } = {},
): string[][] {
  const input = withoutBom(text);
  const delimiter =
    options.delimiter === undefined || options.delimiter === 'auto'
      ? detectDelimiter(input)
      : options.delimiter;

  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let fieldWasQuoted = false;
  let inQuotes = false;
  let afterClosingQuote = false;
  let line = 1;
  let column = 0;
  let quoteLine = 0;
  let quoteColumn = 0;

  function endField(): void {
    record.push(field);
    field = '';
    fieldWasQuoted = false;
    afterClosingQuote = false;
  }

  function endRecord(): void {
    // A line with nothing on it is skipped; a lone "" is a record with one empty field.
    const blank = record.length === 0 && field === '' && !fieldWasQuoted;
    endField();
    if (!blank) records.push(record);
    record = [];
  }

  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    column++;

    if (inQuotes) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
          column++;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
        }
      } else {
        field += char;
        if (char === '\n' || (char === '\r' && input[i + 1] !== '\n')) {
          line++;
          column = 0;
        }
      }
      continue;
    }

    if (char === delimiter) {
      endField();
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && input[i + 1] === '\n') i++;
      endRecord();
      line++;
      column = 0;
    } else if (afterClosingQuote) {
      throw new CsvError('unexpected character after closing quote', line, column);
    } else if (char === '"') {
      if (field !== '') throw new CsvError('quote inside an unquoted field', line, column);
      inQuotes = true;
      fieldWasQuoted = true;
      quoteLine = line;
      quoteColumn = column;
    } else {
      field += char;
    }
  }

  if (inQuotes) throw new CsvError('quoted field is not closed', quoteLine, quoteColumn);
  if (field !== '' || fieldWasQuoted || record.length > 0) endRecord();
  return records;
}

const FORMULA_START = /^[=+\-@\t\r]/;

function cell(value: CsvValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError('CSV value must be a finite number');
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) return value.toISOString();
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Comma-separated, CRLF after every record. `bom: true` for files meant for Excel. */
export function stringifyCsv(rows: CsvValue[][], options: { bom?: boolean } = {}): string {
  const body = rows.map((row) => `${row.map(cell).join(',')}\r\n`).join('');
  return options.bom ? BOM + body : body;
}
