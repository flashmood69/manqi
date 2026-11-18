// Small rules of the technician screens (DECISIONS B-77): labor quick-picks, "since start",
// the remembered labor category, the quick-note phrases and the offline part search. No I/O except the optional
// localStorage access, which never throws.

import type { MessageKey } from '../../../shared/i18n/index.ts';
import { LABOR_MAX_MINUTES, type WoEvent } from '../../../shared/schemas/work-orders.ts';

/** Minutes offered as one-tap labor entries. */
export const QUICK_MINUTES = [15, 30, 45, 60, 90, 120] as const;

/** Phrases a tap adds to the note box; the technician can still edit before sending. */
export const QUICK_NOTES = [
  'tech.note.done_as_planned',
  'tech.note.waiting_parts',
  'tech.note.needs_follow_up',
  'tech.note.no_access',
  'tech.note.cleaned_inspected',
] as const satisfies readonly MessageKey[];

/**
 * Minutes since `userId` last started or resumed the work order, rounded up to 5 (at least 5,
 * at most one labor entry, B-50); null when the work is not in progress or was not started by
 * them. `now` is passed in.
 */
export function minutesSinceStart(
  events: readonly WoEvent[],
  userId: string,
  now: Date,
): number | null {
  let since: string | null = null;
  for (const e of events) {
    if (e.event_type !== 'status_change') continue;
    if (e.to_status === 'in_progress' && e.user_id === userId) since = e.occurred_at;
    else if (e.to_status !== 'in_progress') since = null;
  }
  if (since === null) return null;
  const elapsed = (now.getTime() - Date.parse(since)) / 60_000;
  const rounded = Math.max(5, Math.ceil(elapsed / 5) * 5);
  return Math.min(rounded, LABOR_MAX_MINUTES);
}

/** `text` with `phrase` added on a new line (or as the whole text when empty). */
export function appendPhrase(text: string, phrase: string): string {
  const trimmed = text.trimEnd();
  return trimmed === '' ? phrase : `${trimmed}\n${phrase}`;
}

/** localStorage: the labor category last used on this device (B-77). */
export const LABOR_CATEGORY_KEY = 'manqi.tech.labor_category';

export function readLaborCategory(): string {
  try {
    return localStorage.getItem(LABOR_CATEGORY_KEY) ?? '';
  } catch {
    return '';
  }
}

export function writeLaborCategory(id: string): void {
  try {
    if (id === '') localStorage.removeItem(LABOR_CATEGORY_KEY);
    else localStorage.setItem(LABOR_CATEGORY_KEY, id);
  } catch {
    // Storage blocked: the choice lasts until the page is left.
  }
}

/** At most this many parts answer a search, like the online catalog search. */
export const PART_SEARCH_LIMIT = 20;

/**
 * Parts of `catalog` whose code or name contains `q` (ignoring case), in catalog order, at most
 * PART_SEARCH_LIMIT: the online catalog search (B-62) over the offline store (B-82). An empty
 * search finds nothing.
 */
export function searchParts<T extends { code: string; name: string }>(
  catalog: readonly T[],
  q: string,
): T[] {
  const term = q.trim().toLowerCase();
  if (term === '') return [];
  return catalog
    .filter((p) => p.code.toLowerCase().includes(term) || p.name.toLowerCase().includes(term))
    .slice(0, PART_SEARCH_LIMIT);
}
