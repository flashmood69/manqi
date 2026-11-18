// Offline sync rules (ARCHITECTURE §10, DECISIONS B-81). Pure: no I/O, no clock.

/**
 * When an offline change is recorded as having happened (`occurred_at` of its timeline entry or
 * stock movement): the time the device recorded it, but never after the server's time (a fast
 * device clock) and never before the work order's latest timeline entry (a slow device clock, or
 * work recorded online meanwhile). The timeline therefore stays in the order it was synced, and
 * "the latest completion" stays the one synced last.
 */
export function offlineOccurredAt(input: {
  /** The op's `created_at` on the device. */
  clientAt: Date;
  /** The server's time of the push. */
  serverNow: Date;
  /** `occurred_at` of the work order's latest timeline entry; null when it has none. */
  latestAt: Date | null;
}): Date {
  let at = input.clientAt.getTime();
  if (input.latestAt !== null) at = Math.max(at, input.latestAt.getTime());
  return new Date(Math.min(at, input.serverNow.getTime()));
}
