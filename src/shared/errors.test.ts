import { expect, test } from 'vitest';
import { AppError, ERROR_CODES, ERROR_STATUS } from './errors.ts';

test('AppError carries code, HTTP status from the code, message and details', () => {
  const err = new AppError('NOT_FOUND', 'Asset not found', { id: 'A-1' });
  expect(err).toBeInstanceOf(Error);
  expect(err.name).toBe('AppError');
  expect(err.code).toBe('NOT_FOUND');
  expect(err.status).toBe(404);
  expect(err.message).toBe('Asset not found');
  expect(err.details).toEqual({ id: 'A-1' });
});

test('AppError details default to an empty object', () => {
  expect(new AppError('BAD_REQUEST', 'Bad').details).toEqual({});
});

test('every code has an HTTP error status', () => {
  expect(ERROR_STATUS).toEqual({
    VALIDATION_FAILED: 400,
    WRONG_PASSWORD: 400,
    BAD_REQUEST: 400,
    UNAUTHENTICATED: 401,
    INVALID_CREDENTIALS: 401,
    FORBIDDEN: 403,
    PASSWORD_CHANGE_REQUIRED: 403,
    NOT_FOUND: 404,
    VERSION_CONFLICT: 409,
    EMAIL_TAKEN: 409,
    CODE_TAKEN: 409,
    FIELD_IN_USE: 409,
    NAME_TAKEN: 409,
    TEMPLATE_IN_USE: 409,
    TEMPLATE_ARCHIVED: 409,
    PART_ARCHIVED: 409,
    UNIT_IN_USE: 409,
    INSUFFICIENT_STOCK: 409,
    RETURN_EXCEEDS_USE: 409,
    HAS_ACTIVE_CHILDREN: 409,
    PARENT_ARCHIVED: 409,
    ASSET_ARCHIVED: 409,
    SENSOR_ARCHIVED: 409,
    SENSOR_NOT_COUNTER: 409,
    SENSOR_IN_USE: 409,
    METER_DECREASED: 409,
    SENSOR_HAS_READINGS: 409,
    SETUP_COMPLETE: 409,
    CANNOT_CHANGE_SELF: 409,
    LAST_ADMIN: 409,
    WO_CLOSED: 409,
    WO_INVALID_TRANSITION: 409,
    WO_NO_ASSIGNEE: 409,
    WO_VERIFIER_IS_COMPLETER: 409,
    WO_VERIFICATION_DISABLED: 409,
    WO_COMPLETION_INCOMPLETE: 409,
    REQUEST_DECIDED: 409,
    PORTAL_PIN_WRONG: 403,
    BACKUP_RUNNING: 409,
    FILE_ID_TAKEN: 409,
    PAYLOAD_TOO_LARGE: 413,
    UNSUPPORTED_MEDIA_TYPE: 415,
    IMPORT_INVALID: 422,
    RATE_LIMITED: 429,
    INTERNAL_ERROR: 500,
  });
});

test('error codes are unique UPPER_SNAKE strings', () => {
  expect(ERROR_CODES).toEqual(Object.keys(ERROR_STATUS));
  for (const code of ERROR_CODES) expect(code).toMatch(/^[A-Z]+(_[A-Z]+)*$/);
});
