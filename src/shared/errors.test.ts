import { expect, test } from 'vitest';
import { AppError, ERROR_CODES } from './errors.ts';

test('AppError carries code, HTTP status, message and details', () => {
  const err = new AppError('NOT_FOUND', 404, 'Asset not found', { id: 'A-1' });
  expect(err).toBeInstanceOf(Error);
  expect(err.name).toBe('AppError');
  expect(err.code).toBe('NOT_FOUND');
  expect(err.status).toBe(404);
  expect(err.message).toBe('Asset not found');
  expect(err.details).toEqual({ id: 'A-1' });
});

test('AppError details default to an empty object', () => {
  expect(new AppError('BAD_REQUEST', 400, 'Bad').details).toEqual({});
});

test('error codes are unique UPPER_SNAKE strings', () => {
  expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  for (const code of ERROR_CODES) expect(code).toMatch(/^[A-Z]+(_[A-Z]+)*$/);
});
