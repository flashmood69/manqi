// Dates and numbers for display (CLAUDE.md: Intl, shown in the site's time zone).

const LOCALE = 'en';

/** An instant (ISO string) in a site's time zone, e.g. "15 Nov 2026, 10:00". */
export function formatInstant(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat(LOCALE, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(iso));
}

/**
 * A calendar date `YYYY-MM-DD`, e.g. "29 Feb 2024". It names a day, not an instant, so it is
 * formatted in UTC and never shifts with a time zone.
 */
export function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  return new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 6 }).format(value);
}

/** A ratio from 0 to 1 as a whole percentage, e.g. 0.5 → "50%". */
export function formatPercent(ratio: number): string {
  return new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 0 }).format(
    ratio,
  );
}
