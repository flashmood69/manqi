// Work requests (ARCHITECTURE §7, PRD WO-06, WO-11, DECISIONS B-02, B-05, B-30, B-38):
// enumerations. API types and request schemas are added with the request endpoints.

/** B-02: `new → converted` (creates a WO) or `new → rejected` (reason required). */
export const REQUEST_STATUSES = ['new', 'converted', 'rejected'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** `portal`: public form without an account (B-05); `app`: a signed-in user. */
export const REQUEST_SOURCES = ['portal', 'app'] as const;
export type RequestSource = (typeof REQUEST_SOURCES)[number];
