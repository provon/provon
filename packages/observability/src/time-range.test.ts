import { describe, expect, it } from 'vitest';
import {
  allTimeRange,
  clampTimeRangeValueToDuration,
  getTimeRangeDurationMs,
  isAllTimeRangeValue,
  isTimeRangeWithinDurationLimit,
  normalizeTimeRangeValue,
  parseRelativeTimeRange,
  resolveTimeRange,
} from './time-range.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('time range', () => {
  it('accepts arbitrary relative day ranges', () => {
    const nowMs = 200 * 24 * 60 * 60 * 1000;

    expect(parseRelativeTimeRange('66d')).toMatchObject({
      value: '66d',
      amount: 66,
      unit: 'd',
      durationMs: 66 * 24 * 60 * 60 * 1000,
    });
    expect(resolveTimeRange('66d', nowMs)).toEqual({
      startMs: nowMs - 66 * 24 * 60 * 60 * 1000,
      endMs: nowMs,
    });
  });

  it('normalizes relative ranges and preset aliases', () => {
    expect(normalizeTimeRangeValue(' 66D ', '7d')).toBe('66d');
    expect(normalizeTimeRangeValue('1d', '7d')).toBe('24h');
  });

  it('falls back to the default one-day range', () => {
    const nowMs = 200 * 24 * 60 * 60 * 1000;
    expect(resolveTimeRange('forever', nowMs)).toEqual({
      startMs: nowMs - 24 * 60 * 60 * 1000,
      endMs: nowMs,
    });
  });

  it('rejects malformed relative ranges', () => {
    expect(parseRelativeTimeRange('0d')).toBeNull();
    expect(parseRelativeTimeRange('-1d')).toBeNull();
    expect(parseRelativeTimeRange('1w')).toBeNull();
  });
});

describe('all time', () => {
  it('recognizes and normalizes the all token', () => {
    expect(isAllTimeRangeValue('all')).toBe(true);
    expect(isAllTimeRangeValue(' ALL ')).toBe(true);
    expect(isAllTimeRangeValue('allday')).toBe(false);
    expect(normalizeTimeRangeValue(' ALL ', '7d')).toBe(allTimeRange);
  });

  it('resolves to the maximal window', () => {
    const nowMs = 200 * DAY_MS;
    expect(resolveTimeRange('all', nowMs)).toEqual({ startMs: 0, endMs: nowMs });
  });

  it('has no finite duration and fits any limit', () => {
    expect(getTimeRangeDurationMs('all')).toBeNull();
    expect(isTimeRangeWithinDurationLimit('all', DAY_MS)).toBe(true);
  });

  it('is never rewritten by clamping', () => {
    expect(clampTimeRangeValueToDuration('all', DAY_MS)).toBe(allTimeRange);
  });
});

describe('retention duration limits', () => {
  it('reports the window duration for presets, relative ranges, and custom intervals', () => {
    expect(getTimeRangeDurationMs('30d')).toBe(30 * DAY_MS);
    expect(getTimeRangeDurationMs('66d')).toBe(66 * DAY_MS);
    const start = 1_000 * DAY_MS;
    const end = 1_000 * DAY_MS + 3 * DAY_MS;
    expect(getTimeRangeDurationMs(`${start}-${end}`)).toBe(3 * DAY_MS);
    expect(getTimeRangeDurationMs('forever')).toBeNull();
  });

  it('passes every range when the limit is unrestricted', () => {
    expect(isTimeRangeWithinDurationLimit('90d', null)).toBe(true);
    expect(isTimeRangeWithinDurationLimit('90d', undefined)).toBe(true);
    expect(clampTimeRangeValueToDuration('30d', null)).toBe('30d');
  });

  it('accepts ranges at or below the limit and rejects longer ones', () => {
    expect(isTimeRangeWithinDurationLimit('24h', 7 * DAY_MS)).toBe(true);
    expect(isTimeRangeWithinDurationLimit('7d', 7 * DAY_MS)).toBe(true);
    expect(isTimeRangeWithinDurationLimit('14d', 7 * DAY_MS)).toBe(false);
    expect(isTimeRangeWithinDurationLimit('90d', 90 * DAY_MS)).toBe(true);
  });

  it('clamps over-long preset and relative ranges to the largest fitting preset', () => {
    expect(clampTimeRangeValueToDuration('30d', 7 * DAY_MS)).toBe('7d');
    expect(clampTimeRangeValueToDuration('66d', 7 * DAY_MS)).toBe('7d');
    expect(clampTimeRangeValueToDuration('90d', 90 * DAY_MS)).toBe('90d');
    // Max plan (180 days): every preset fits, so nothing clamps.
    expect(clampTimeRangeValueToDuration('90d', 180 * DAY_MS)).toBe('90d');
  });

  it('clamps a custom interval by anchoring its end and pulling start forward', () => {
    const end = 1_000 * DAY_MS + 5 * DAY_MS;
    const start = end - 30 * DAY_MS;
    expect(clampTimeRangeValueToDuration(`${start}-${end}`, 7 * DAY_MS)).toBe(
      `${end - 7 * DAY_MS}-${end}`,
    );
    // Already short enough is preserved (normalized to start then end).
    const shortStart = end - 2 * DAY_MS;
    expect(clampTimeRangeValueToDuration(`${end}-${shortStart}`, 7 * DAY_MS)).toBe(
      `${shortStart}-${end}`,
    );
  });
});
