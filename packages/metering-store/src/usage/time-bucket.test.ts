import { describe, expect, it } from 'vitest';
import { addUtcDays, utcDayKey, utcDayStart, utcMonthStart } from './time-bucket.js';

describe('time buckets', () => {
  it('formats UTC day keys independently of the local timezone', () => {
    expect(utcDayKey(Date.UTC(2026, 0, 31, 23, 59))).toBe('2026-01-31');
    expect(utcDayKey(Date.UTC(2026, 1, 1, 0, 0))).toBe('2026-02-01');
  });

  it('anchors UTC month starts', () => {
    expect(utcMonthStart(Date.UTC(2026, 0, 31, 23))).toBe(Date.UTC(2026, 0, 1));
    expect(utcMonthStart(Date.UTC(2024, 11, 31))).toBe(Date.UTC(2024, 11, 1));
  });

  it('round-trips day keys and adds days', () => {
    expect(utcDayStart('2026-01-31')).toBe(Date.UTC(2026, 0, 31));
    expect(addUtcDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(() => utcDayStart('not-a-day')).toThrow('Invalid UTC day key');
  });
});
