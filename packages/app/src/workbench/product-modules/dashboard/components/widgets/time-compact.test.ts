import { describe, expect, it } from 'vitest';
import { formatShortTime } from './time-compact';

const NOW = new Date('2026-10-15T12:00:00Z').getTime();

describe('formatShortTime', () => {
  it('returns now for very recent timestamps', () => {
    expect(formatShortTime(NOW - 5_000, NOW)).toBe('now');
  });

  it('renders minutes', () => {
    expect(formatShortTime(NOW - 39 * 60_000, NOW)).toBe('39m');
  });

  it('renders hours', () => {
    expect(formatShortTime(NOW - 9 * 3_600_000, NOW)).toBe('9h');
  });

  it('renders days', () => {
    expect(formatShortTime(NOW - 3 * 86_400_000, NOW)).toBe('3d');
  });

  it('renders weeks', () => {
    expect(formatShortTime(NOW - 14 * 86_400_000, NOW)).toBe('2w');
  });

  it('returns empty for invalid timestamps', () => {
    expect(formatShortTime(0, NOW)).toBe('');
    expect(formatShortTime(Number.NaN, NOW)).toBe('');
  });
});
