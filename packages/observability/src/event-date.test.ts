import { describe, expect, it } from 'vitest';
import { eventDateFromMs, normalizeEventDate, normalizeEventDateRange } from './event-date.js';

describe('event date partition keys', () => {
  it('derives UTC YYYY-MM-DD keys from epoch milliseconds', () => {
    expect(eventDateFromMs(0)).toBe('1970-01-01');
    expect(eventDateFromMs(Date.UTC(2026, 6, 13, 23, 59, 59, 999))).toBe('2026-07-13');
  });

  it('accepts only valid calendar dates', () => {
    expect(normalizeEventDate('2024-02-29')).toBe('2024-02-29');
    expect(normalizeEventDate('2023-02-29')).toBeNull();
    expect(normalizeEventDate('2026-13-01')).toBeNull();
    expect(normalizeEventDate('2026-7-13')).toBeNull();
  });

  it('normalizes external range input before query pushdown', () => {
    expect(normalizeEventDateRange({ startDate: '2026-07-01', endDate: '2026-07-13' })).toEqual({
      startDate: '2026-07-01',
      endDate: '2026-07-13',
    });
    expect(() => normalizeEventDateRange({ startDate: '2026-02-30' })).toThrow(
      /eventDate\.startDate/,
    );
  });
});
