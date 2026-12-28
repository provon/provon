import { describe, expect, it } from 'vitest';
import { findingStatsBucketMs, normalizeFindingStatsBucketMs } from './stats.js';

const HOUR = 60 * 60 * 1_000;
const DAY = 24 * HOUR;

describe('findingStatsBucketMs', () => {
  it('picks an interval that keeps the range near 48 buckets', () => {
    expect(findingStatsBucketMs({ startMs: 0, endMs: 24 * HOUR })).toBe(30 * 60_000);
    expect(findingStatsBucketMs({ startMs: 0, endMs: 7 * DAY })).toBe(6 * HOUR);
    expect(findingStatsBucketMs({ startMs: 0, endMs: 30 * DAY })).toBe(DAY);
  });

  it('falls back to the widest interval for very large ranges', () => {
    expect(findingStatsBucketMs({ startMs: 0, endMs: 365 * DAY })).toBe(30 * DAY);
  });
});

describe('normalizeFindingStatsBucketMs', () => {
  it('floors positive finite values and rejects invalid input', () => {
    expect(normalizeFindingStatsBucketMs(12.9)).toBe(12);
    expect(normalizeFindingStatsBucketMs(0)).toBe(1);
    expect(normalizeFindingStatsBucketMs(Number.NaN)).toBe(1);
  });
});
