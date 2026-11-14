// Recognize PostgreSQL constraint violations by SQLSTATE, so services can map them to
// API errors (e.g. a duplicate code → 409). Pass `constraint` to match one constraint only.

import pg from 'pg';

function isViolation(err: unknown, sqlState: string, constraint: string | undefined): boolean {
  return (
    err instanceof pg.DatabaseError &&
    err.code === sqlState &&
    (constraint === undefined || err.constraint === constraint)
  );
}

/** SQLSTATE 23505 unique_violation. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  return isViolation(err, '23505', constraint);
}

/** SQLSTATE 23503 foreign_key_violation. */
export function isForeignKeyViolation(err: unknown, constraint?: string): boolean {
  return isViolation(err, '23503', constraint);
}

/** SQLSTATE 23514 check_violation. */
export function isCheckViolation(err: unknown, constraint?: string): boolean {
  return isViolation(err, '23514', constraint);
}
