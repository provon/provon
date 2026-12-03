/**
 * UTC time bucketing for usage aggregates. Days are `yyyy-MM-dd` strings to
 * match the warehouse `event_date` convention; period anchors are epoch
 * milliseconds at the UTC first day of a month.
 */

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Format an epoch-millisecond timestamp as its UTC `yyyy-MM-dd` day key. */
export function utcDayKey(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

/** First millisecond of the UTC natural month containing the timestamp. */
export function utcMonthStart(timestampMs: number): number {
  const date = new Date(timestampMs);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

/** First millisecond of the UTC day `yyyy-MM-dd`; throws on a malformed key. */
export function utcDayStart(day: string): number {
  const timestamp = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp)) throw new Error(`Invalid UTC day key: ${day}`);
  return timestamp;
}

/** Day key exactly `days` after the given day key. */
export function addUtcDays(day: string, days: number): string {
  return utcDayKey(utcDayStart(day) + days * MS_PER_DAY);
}
