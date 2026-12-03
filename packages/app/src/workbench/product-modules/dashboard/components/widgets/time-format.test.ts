import { describe, expect, it } from 'vitest';
import { formatRelativeTime } from './time-format';

// Fixed reference point so the suite never depends on the wall clock.
const NOW = Date.parse('2025-01-01T12:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

describe('formatRelativeTime', () => {
  it('returns an empty string for non-finite timestamps', () => {
    expect(formatRelativeTime(NaN, NOW)).toBe('');
    expect(formatRelativeTime(Infinity, NOW)).toBe('');
  });

  it('renders "now" for a timestamp at the reference point', () => {
    expect(formatRelativeTime(NOW, NOW)).toBe('now');
  });

  it('renders seconds for a sub-minute past timestamp', () => {
    expect(formatRelativeTime(NOW - 45_000, NOW)).toBe('45 seconds ago');
  });

  it('renders minutes for a few minutes ago', () => {
    expect(formatRelativeTime(NOW - 5 * MIN, NOW)).toBe('5 minutes ago');
  });

  it('renders hours for a few hours ago', () => {
    expect(formatRelativeTime(NOW - 3 * HOUR, NOW)).toBe('3 hours ago');
  });

  it('renders days for a couple days ago', () => {
    expect(formatRelativeTime(NOW - 2 * DAY, NOW)).toBe('2 days ago');
  });

  it('renders a week ago for roughly a week back', () => {
    expect(formatRelativeTime(NOW - 7 * DAY, NOW)).toBe('last week');
  });

  it('renders future timestamps with "in …"', () => {
    expect(formatRelativeTime(NOW + 2 * HOUR, NOW)).toBe('in 2 hours');
    expect(formatRelativeTime(NOW + 30 * MIN, NOW)).toBe('in 30 minutes');
  });
});
