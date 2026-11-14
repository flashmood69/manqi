import { describe, expect, test } from 'vitest';
import { CsvError, detectDelimiter, parseCsv, stringifyCsv } from './csv.ts';

function parseError(text: string, delimiter: ',' | ';' = ','): CsvError {
  try {
    parseCsv(text, { delimiter });
  } catch (err) {
    if (err instanceof CsvError) return err;
    throw err;
  }
  throw new Error('expected CsvError');
}

describe('parseCsv (RFC 4180)', () => {
  test('simple records with CRLF, LF or CR line endings', () => {
    const expected = [
      ['code', 'name'],
      ['P-1', 'Pump'],
    ];
    expect(parseCsv('code,name\r\nP-1,Pump\r\n')).toEqual(expected);
    expect(parseCsv('code,name\nP-1,Pump\n')).toEqual(expected);
    expect(parseCsv('code,name\rP-1,Pump')).toEqual(expected);
  });

  test('quoted fields may contain delimiters, quotes and line breaks', () => {
    const text = 'a,b,c\r\n"x, y","say ""hi""","line 1\r\nline 2"\r\n';
    expect(parseCsv(text)).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'say "hi"', 'line 1\r\nline 2'],
    ]);
  });

  test('empty fields, empty quoted fields and spaces are kept', () => {
    expect(parseCsv('a,,c\r\n"",  b ,\r\n')).toEqual([
      ['a', '', 'c'],
      ['', '  b ', ''],
    ]);
  });

  test('a UTF-8 BOM is removed and non-ASCII text is kept', () => {
    expect(parseCsv('﻿nome,città\r\nPompa,Bolzano')).toEqual([
      ['nome', 'città'],
      ['Pompa', 'Bolzano'],
    ]);
  });

  test('blank lines are skipped, including the trailing newline', () => {
    expect(parseCsv('a\r\n\r\nb\n\n')).toEqual([['a'], ['b']]);
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('﻿\r\n')).toEqual([]);
  });

  test('a last record without newline is kept, including a quoted empty field', () => {
    expect(parseCsv('a,b')).toEqual([['a', 'b']]);
    expect(parseCsv('""')).toEqual([['']]);
  });

  test('semicolon as delimiter', () => {
    expect(parseCsv('code;qty\r\nP-1;"1,5"', { delimiter: ';' })).toEqual([
      ['code', 'qty'],
      ['P-1', '1,5'],
    ]);
  });

  test('auto-detects the delimiter by default', () => {
    expect(parseCsv('code;name;note\r\nP-1;Pump;"a, b"')).toEqual([
      ['code', 'name', 'note'],
      ['P-1', 'Pump', 'a, b'],
    ]);
    expect(parseCsv('code,name\r\nP-1,"x;y"')).toEqual([
      ['code', 'name'],
      ['P-1', 'x;y'],
    ]);
  });

  test('malformed input reports line and column', () => {
    expect(parseError('a,b\r\n"open,c\r\n')).toMatchObject({
      message: 'CSV line 2, column 1: quoted field is not closed',
      line: 2,
      column: 1,
    });
    expect(parseError('a,b\r\n"x"y,c')).toMatchObject({
      message: 'CSV line 2, column 4: unexpected character after closing quote',
      line: 2,
      column: 4,
    });
    expect(parseError('a,b\nc,d"e"')).toMatchObject({
      message: 'CSV line 2, column 4: quote inside an unquoted field',
      line: 2,
      column: 4,
    });
    expect(parseError('"multi\nline",ok\nbad"')).toMatchObject({ line: 3, column: 4 });
    expect(parseError('a;b"', ';')).toMatchObject({ line: 1, column: 4 });
    expect(parseError('"x').name).toBe('CsvError');
  });
});

describe('detectDelimiter', () => {
  test('uses the first line, ignoring quoted text', () => {
    expect(detectDelimiter('a;b;c\r\n1,2,3')).toBe(';');
    expect(detectDelimiter('a,b\r\n1;2;3;4')).toBe(',');
    expect(detectDelimiter('"x;y;z",b')).toBe(',');
    expect(detectDelimiter('"a ""q"";";b;c')).toBe(';');
    expect(detectDelimiter('﻿a;b')).toBe(';');
  });

  test('defaults to comma when there is no clear signal', () => {
    expect(detectDelimiter('single')).toBe(',');
    expect(detectDelimiter('')).toBe(',');
    expect(detectDelimiter('a,b;c')).toBe(',');
  });
});

describe('stringifyCsv', () => {
  test('writes CRLF records with a trailing CRLF', () => {
    expect(
      stringifyCsv([
        ['code', 'name'],
        ['P-1', 'Pump'],
      ]),
    ).toBe('code,name\r\nP-1,Pump\r\n');
    expect(stringifyCsv([])).toBe('');
  });

  test('quotes only fields with a comma, quote or line break', () => {
    expect(stringifyCsv([['a,b', 'say "hi"', 'l1\nl2', 'l1\rl2', 'plain', ' sp ', 'a;b']])).toBe(
      '"a,b","say ""hi""","l1\nl2","l1\rl2",plain, sp ,a;b\r\n',
    );
  });

  test('numbers, booleans, dates and empty values', () => {
    expect(
      stringifyCsv([[12.5, -3, 0, true, false, null, undefined, new Date('2026-11-14T10:00:00Z')]]),
    ).toBe('12.5,-3,0,true,false,,,2026-11-14T10:00:00.000Z\r\n');
  });

  test('rejects numbers that are not finite', () => {
    expect(() => stringifyCsv([[Number.NaN]])).toThrow('CSV value must be a finite number');
    expect(() => stringifyCsv([[Number.POSITIVE_INFINITY]])).toThrow(RangeError);
  });

  test('defuses text that a spreadsheet would run as a formula', () => {
    expect(
      stringifyCsv([['=1+1', '+SUM(A1)', '-2 bearings', '@cmd', '\tx', '\rx', 'a=b', '']]),
    ).toBe(`'=1+1,'+SUM(A1),'-2 bearings,'@cmd,'\tx,"'\rx",a=b,\r\n`);
    // Numbers are data, not formulas.
    expect(stringifyCsv([[-2]])).toBe('-2\r\n');
  });

  test('adds a UTF-8 BOM when asked (for Excel)', () => {
    expect(stringifyCsv([['città']], { bom: true })).toBe('﻿città\r\n');
  });

  test('round-trips through parseCsv', () => {
    const rows = [
      ['code', 'note', 'empty'],
      ['P-1', 'a, "b"\r\nc', ''],
    ];
    expect(parseCsv(stringifyCsv(rows, { bom: true }))).toEqual(rows);
  });
});
