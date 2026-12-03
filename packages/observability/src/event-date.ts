declare const eventDateStringBrand: unique symbol;

export type EventDateString = string & { readonly [eventDateStringBrand]: true };

export interface EventDateRange {
  startDate?: EventDateString;
  endDate?: EventDateString;
}

export interface EventDateRangeInput {
  startDate?: string | null;
  endDate?: string | null;
}

export function eventDateFromMs(timeMs: number): EventDateString {
  if (!Number.isFinite(timeMs)) {
    throw new Error('Event date source time must be finite');
  }
  return assertEventDateString(
    new Date(Math.max(0, Math.floor(timeMs))).toISOString().slice(0, 10),
  );
}

export function eventDateRangeFromMs(
  startMs: number | undefined,
  endMs: number | undefined,
): EventDateRange {
  return {
    ...(Number.isFinite(startMs) ? { startDate: eventDateFromMs(startMs!) } : {}),
    ...(Number.isFinite(endMs) ? { endDate: eventDateFromMs(endMs!) } : {}),
  };
}

export function normalizeEventDateRange(
  range: EventDateRangeInput | undefined,
  label = 'eventDate',
): EventDateRange {
  if (!range) return {};
  return {
    ...(range.startDate
      ? { startDate: assertEventDateString(range.startDate, `${label}.startDate`) }
      : {}),
    ...(range.endDate ? { endDate: assertEventDateString(range.endDate, `${label}.endDate`) } : {}),
  };
}

export function normalizeEventDate(value: unknown): EventDateString | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return isValidEventDate(normalized) ? (normalized as EventDateString) : null;
}

export function assertEventDateString(value: string, label = 'event_date'): EventDateString {
  const normalized = normalizeEventDate(value);
  if (!normalized) {
    throw new Error(`${label} must be a UTC date string in YYYY-MM-DD format`);
  }
  return normalized;
}

export function isEventDateString(value: string): value is EventDateString {
  return normalizeEventDate(value) !== null;
}

function isValidEventDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12) return false;
  return day >= 1 && day <= daysInMonth(year, month);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}
