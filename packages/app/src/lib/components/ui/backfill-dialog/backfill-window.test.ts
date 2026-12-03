import { describe, expect, it } from 'vitest';
import {
  BACKFILL_RANGE_OPTIONS,
  DEFAULT_BACKFILL_MAX_CONVERSATIONS,
  MAX_BACKFILL_MAX_CONVERSATIONS,
  normalizeBackfillBudget,
  resolveBackfillWindow,
  toDateTimeLocalValue,
} from './backfill-window';

const NOW = Date.UTC(2026, 8, 14, 12, 0, 0);

describe('resolveBackfillWindow', () => {
  it('resolves a relative preset ending at now', () => {
    const result = resolveBackfillWindow({ preset: '30d', now: NOW });
    expect(result).toEqual({
      ok: true,
      window: {
        startMs: NOW - 30 * 24 * 60 * 60 * 1000,
        endMs: NOW,
        rangeLabel: 'Last 30 days',
      },
    });
  });

  it('starts all-time sweeps at the epoch', () => {
    const result = resolveBackfillWindow({ preset: 'all', now: NOW });
    expect(result).toEqual({
      ok: true,
      window: { startMs: 0, endMs: NOW, rangeLabel: 'All time' },
    });
  });

  it('resolves every preset without custom inputs', () => {
    for (const option of BACKFILL_RANGE_OPTIONS) {
      const result = resolveBackfillWindow({ preset: option.value, now: NOW });
      expect(result.ok).toBe(true);
    }
  });

  it('accepts a valid custom window', () => {
    const result = resolveBackfillWindow({
      preset: 'custom',
      customStart: '2026-09-01T00:00',
      customEnd: '2026-09-14T12:00',
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.window.startMs).toBe(Date.parse('2026-09-01T00:00'));
    expect(result.window.endMs).toBe(Date.parse('2026-09-14T12:00'));
    expect(result.window.rangeLabel).toContain('2026');
  });

  it('rejects missing or unparseable custom bounds', () => {
    expect(resolveBackfillWindow({ preset: 'custom', now: NOW }).ok).toBe(false);
    expect(
      resolveBackfillWindow({
        preset: 'custom',
        customStart: 'nope',
        customEnd: '2026-09-14T12:00',
        now: NOW,
      }).ok,
    ).toBe(false);
  });

  it('rejects an inverted custom window', () => {
    const result = resolveBackfillWindow({
      preset: 'custom',
      customStart: '2026-09-14T12:00',
      customEnd: '2026-09-01T00:00',
      now: NOW,
    });
    expect(result).toEqual({ ok: false, error: 'Start must be before end.' });
  });

  it('rejects a future end beyond the rounding tolerance', () => {
    const result = resolveBackfillWindow({
      preset: 'custom',
      customStart: '2026-09-01T00:00',
      customEnd: '2026-09-15T12:00',
      now: NOW,
    });
    expect(result).toEqual({ ok: false, error: 'End cannot be in the future.' });
  });
});

describe('normalizeBackfillBudget', () => {
  it('accepts the default and the server maximum', () => {
    expect(normalizeBackfillBudget(DEFAULT_BACKFILL_MAX_CONVERSATIONS)).toEqual({
      ok: true,
      value: DEFAULT_BACKFILL_MAX_CONVERSATIONS,
    });
    expect(normalizeBackfillBudget(String(MAX_BACKFILL_MAX_CONVERSATIONS))).toEqual({
      ok: true,
      value: MAX_BACKFILL_MAX_CONVERSATIONS,
    });
  });

  it('rejects non-integers, zero, and over-cap values', () => {
    expect(normalizeBackfillBudget('12.5').ok).toBe(false);
    expect(normalizeBackfillBudget(0).ok).toBe(false);
    expect(normalizeBackfillBudget(MAX_BACKFILL_MAX_CONVERSATIONS + 1).ok).toBe(false);
  });
});

describe('toDateTimeLocalValue', () => {
  it('formats local time with zero padding', () => {
    const value = toDateTimeLocalValue(new Date(2026, 0, 2, 3, 4).getTime());
    expect(value).toBe('2026-01-02T03:04');
  });
});
