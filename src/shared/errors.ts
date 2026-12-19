// API error codes and the error type services throw (ARCHITECTURE §8).
// Codes are stable: clients and the offline outbox rely on them. Each code has one HTTP
// status. Feature-specific codes (e.g. WO_INVALID_TRANSITION) are added with their feature.
// Error responses look like `{ "error": { "code", "message", "details" } }`.

export const ERROR_STATUS = {
  VALIDATION_FAILED: 400,
  /** Changing one's own password: the current password is wrong. */
  WRONG_PASSWORD: 400,
  BAD_REQUEST: 400,
  UNAUTHENTICATED: 401,
  /** Login with an unknown email, a wrong password or a disabled account (one message for all). */
  INVALID_CREDENTIALS: 401,
  FORBIDDEN: 403,
  /** The signed-in user has a temporary password and must change it first (B-21). */
  PASSWORD_CHANGE_REQUIRED: 403,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  /** Another user already has this email address. */
  EMAIL_TAKEN: 409,
  /** Another site, asset type, part, or lookup of the same category, already has this code. */
  CODE_TAKEN: 409,
  /** A field or select option to be removed from an asset type still has values (B-32). */
  FIELD_IN_USE: 409,
  /** Another PM template, possibly an archived one, already has this name (B-56). */
  NAME_TAKEN: 409,
  /** A PM template used by an active schedule cannot be archived (B-56). */
  TEMPLATE_IN_USE: 409,
  /** A PM schedule whose template is archived cannot be restored (B-59). */
  TEMPLATE_ARCHIVED: 409,
  /** An archived part takes no new stock, reorder points or asset links (B-62). */
  PART_ARCHIVED: 409,
  /** A part with stock movements keeps its unit: its quantities are in it (B-62). */
  UNIT_IN_USE: 409,
  /**
   * The movement would take stock below zero and `inventory.allow_negative` is off (B-15);
   * `details.on_hand` is the current stock.
   */
  INSUFFICIENT_STOCK: 409,
  /** A return exceeds what the work order used of the part; `details.used` says how much. */
  RETURN_EXCEEDS_USE: 409,
  /** An asset with children that are not archived cannot be archived (B-33). */
  HAS_ACTIVE_CHILDREN: 409,
  /** An asset under an archived parent cannot be restored (B-33). */
  PARENT_ARCHIVED: 409,
  /** An archived asset takes no new sensors (B-89). */
  ASSET_ARCHIVED: 409,
  /** An archived sensor takes no new rules (B-97). */
  SENSOR_ARCHIVED: 409,
  SENSOR_NOT_COUNTER: 409,
  SENSOR_IN_USE: 409,
  METER_DECREASED: 409,
  /** A sensor with readings keeps its unit and kind: its history is in them (B-89). */
  SENSOR_HAS_READINGS: 409,
  /** First-run setup was already done (a user exists). */
  SETUP_COMPLETE: 409,
  /** An admin may not disable their own account or change their own role (B-22). */
  CANNOT_CHANGE_SELF: 409,
  /** The change would leave no enabled admin (B-22). */
  LAST_ADMIN: 409,
  /** A verified or cancelled work order cannot be edited (B-02 terminal states, B-40). */
  WO_CLOSED: 409,
  /** The work order's status does not allow this transition (B-02). */
  WO_INVALID_TRANSITION: 409,
  /** Starting needs an assignee and self-assignment does not apply (B-02, B-39). */
  WO_NO_ASSIGNEE: 409,
  /** `wo.verify_not_self`: the user who completed the work order cannot verify it (B-02). */
  WO_VERIFIER_IS_COMPLETER: 409,
  /** `wo.require_verification` is off: there is no verify step (B-39). */
  WO_VERIFICATION_DISABLED: 409,
  /**
   * The work order lacks what completion requires (B-04, B-52): `details.missing` lists it,
   * `details.checklist_item_ids` the required steps without a result.
   */
  WO_COMPLETION_INCOMPLETE: 409,
  /** The work request was already converted or rejected (B-02). */
  REQUEST_DECIDED: 409,
  /** The site PIN for portal reports without a label is missing or wrong (B-05). */
  PORTAL_PIN_WRONG: 403,
  /** *Back up now* while a backup is already running (B-100 point 5). */
  BACKUP_RUNNING: 409,
  /** A file with this id exists with other content or from another user (B-47). */
  FILE_ID_TAKEN: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  /** A CSV import has invalid rows; nothing was written. `details.report` lists them. */
  IMPORT_INVALID: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
} as const satisfies Record<string, number>;

export type ErrorCode = keyof typeof ERROR_STATUS;

export const ERROR_CODES = Object.keys(ERROR_STATUS) as ErrorCode[];

export type ErrorBody = {
  error: { code: ErrorCode; message: string; details: Record<string, unknown> };
};

/** Thrown by services and routes; the HTTP error handler turns it into an ErrorBody. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = details;
  }
}
