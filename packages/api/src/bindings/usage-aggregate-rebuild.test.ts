import { describe, expect, it, vi } from 'vitest';
import type { RawUsageFactDailyTotals } from '@provon/telemetry-store/usage/usage-fact-totals';
import { rebuildUsageAggregates } from './usage-aggregate-rebuild.js';

function rawTotal(
  partial: Partial<RawUsageFactDailyTotals> & {
    projectId: string;
    meter: string;
    day: string;
  },
): RawUsageFactDailyTotals {
  const token = partial.meter === 'model_tokens';
  return {
    organizationId: 'org_1',
    units: 1,
    inputTokens: token ? 1 : null,
    cacheReadInputTokens: null,
    cacheCreationInputTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    ...partial,
  };
}

describe('rebuildUsageAggregates', () => {
  it('maps raw daily totals onto a single-period overwrite call against the ledger', async () => {
    const replaceUsageAggregates = vi.fn(async () => ({ dailyRows: 2, periodRows: 2 }));
    const readRawDailyTotals = vi.fn(async () => [
      rawTotal({ projectId: 'p', meter: 'telemetry_records', day: '2026-01-15', units: 5 }),
      rawTotal({
        projectId: 'p',
        meter: 'model_tokens',
        day: '2026-01-15',
        units: 7,
        inputTokens: 4,
        cacheReadInputTokens: 1,
        cacheCreationInputTokens: 0,
        outputTokens: 2,
        reasoningTokens: 0,
      }),
    ]);

    const result = await rebuildUsageAggregates({
      organizationId: 'org_1',
      startDay: '2026-01-01',
      endDay: '2026-01-31',
      periodStart: Date.UTC(2026, 0, 1),
      readRawDailyTotals,
      ledger: { replaceUsageAggregates } as never,
    });

    expect(readRawDailyTotals).toHaveBeenCalledOnce();
    expect(result).toEqual({ dailyRows: 2, periodRows: 2 });
    expect(replaceUsageAggregates).toHaveBeenCalledWith({
      organizationId: 'org_1',
      startDay: '2026-01-01',
      endDay: '2026-01-31',
      periodStart: Date.UTC(2026, 0, 1),
      daily: [
        expect.objectContaining({ meter: 'telemetry_records', day: '2026-01-15', units: 5 }),
        expect.objectContaining({ meter: 'model_tokens', day: '2026-01-15', units: 7 }),
      ],
    });
  });

  it('rejects an unknown raw meter rather than forcing it into the ledger', async () => {
    await expect(
      rebuildUsageAggregates({
        organizationId: 'org_1',
        startDay: '2026-01-01',
        endDay: '2026-01-31',
        periodStart: Date.UTC(2026, 0, 1),
        readRawDailyTotals: async () => [
          rawTotal({ projectId: 'p', meter: 'spans', day: '2026-01-15' }),
        ],
        ledger: { replaceUsageAggregates: vi.fn() } as never,
      }),
    ).rejects.toThrow(/unknown meter/i);
  });

  it('overwrites with an empty bucket set when the raw range has no facts', async () => {
    const replaceUsageAggregates = vi.fn(async () => ({ dailyRows: 0, periodRows: 0 }));
    await rebuildUsageAggregates({
      organizationId: 'org_1',
      startDay: '2026-01-01',
      endDay: '2026-01-31',
      periodStart: Date.UTC(2026, 0, 1),
      readRawDailyTotals: async () => [],
      ledger: { replaceUsageAggregates } as never,
    });
    expect(replaceUsageAggregates).toHaveBeenCalledWith(expect.objectContaining({ daily: [] }));
  });
});
