// API error codes and the error type services throw (ARCHITECTURE §8).
// Codes are stable: clients and the offline outbox rely on them. Add new codes here.
// Error responses look like `{ "error": { "code", "message", "details" } }`.

export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'BAD_REQUEST',
  'NOT_FOUND',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export type ErrorBody = {
  error: { code: ErrorCode; message: string; details: Record<string, unknown> };
};

/** Thrown by services and routes; the HTTP error handler turns it into an ErrorBody. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    status: number,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
