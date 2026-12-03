import { describe, expect, it } from 'vitest';
import {
  mergeUsageSummary,
  prepareUsageAggregates,
  tokenUsageTotalsFromRow,
} from './aggregates.js';
import { emptyMeteredUsageSummary } from './meters.js';
import type { MeteredUsageFactInput } from './ledger.js';
import { utcMonthStart } from './time-bucket.js';

const JAN_15 = Date.UTC(2026, 0, 15, 12);

function fact(overrides: Partial<MeteredUsageFactInput> = {}): MeteredUsageFactInput {
  return {
    organizationId: 'org_1',
    projectId: 'p',
    meter: 'telemetry_records',
    meteredObjectId: 's',
    usageUnits: 1,
    occurredAt: JAN_15,
    ...overrides,
  } as MeteredUsageFactInput;
}

describe('prepareUsageAggregates', () => {
  it('groups facts into daily and period buckets', () => {
    const result = prepareUsageAggregates(
      [
        fact({ meteredObjectId: 'a' }),
        fact({ meteredObjectId: 'b', occurredAt: Date.UTC(2026, 0, 15, 20) }),
        fact({ meteredObjectId: 'c', occurredAt: Date.UTC(2026, 0, 16) }),
      ],
      1234,
    );
    expect(result.daily).toHaveLength(2);
    expect(result.daily[0]).toMatchObject({ day: '2026-01-15', units: 2 });
    expect(result.daily[1]).toMatchObject({ day: '2026-01-16', units: 1 });
    expect(result.period).toHaveLength(1);
    expect(result.period[0]).toMatchObject({
      periodStart: utcMonthStart(JAN_15),
      units: 3,
    });
    expect(result.daily.every((row) => row.updatedAt === 1234)).toBe(true);
  });

  it('keeps token columns null outside model_tokens and sums them for token buckets', () => {
    const result = prepareUsageAggregates(
      [
        fact({ meteredObjectId: 't' }),
        fact({
          meteredObjectId: 'm1',
          meter: 'model_tokens',
          requestedModel: 'auto',
          resolvedModel: 'fixture/model',
          usageUnits: 10,
          tokenUsage: { input: 5, cacheRead: 2, cacheWrite: 1, output: 1, reasoning: 1 },
        }),
        fact({
          meteredObjectId: 'm2',
          meter: 'model_tokens',
          requestedModel: 'auto',
          resolvedModel: 'fixture/model',
          projectId: 'p2',
          usageUnits: 4,
          tokenUsage: { input: 2, cacheRead: 0, cacheWrite: 0, output: 2, reasoning: 0 },
        }),
      ],
      1,
    );
    const telemetry = result.daily.find((row) => row.meter === 'telemetry_records');
    expect(telemetry?.inputTokens).toBeNull();
    const tokens = result.daily.filter((row) => row.meter === 'model_tokens');
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toMatchObject({ units: 10, inputTokens: 5 });
    expect(tokens[1]).toMatchObject({ units: 4, inputTokens: 2 });
  });

  it('honors an explicit period anchor and rejects mixed organizations', () => {
    const anchor = Date.UTC(2026, 0, 9);
    const result = prepareUsageAggregates([fact()], 1, anchor);
    expect(result.period[0]?.periodStart).toBe(anchor);

    expect(() => prepareUsageAggregates([fact(), fact({ organizationId: 'org_2' })], 1)).toThrow(
      'one organization',
    );
    expect(() => prepareUsageAggregates([], 1)).toThrow('empty');
  });
});

describe('summary projection helpers', () => {
  it('merges grouped rows and normalizes zero-row token sums', () => {
    const summary = emptyMeteredUsageSummary();
    mergeUsageSummary(summary, [
      { meter: 'gateway_requests', usageUnits: 3 },
      { meter: 'model_tokens', usageUnits: '7' },
      { meter: 'telemetry_records', usageUnits: null },
    ]);
    expect(summary.usageByMeter).toMatchObject({
      gateway_requests: 3,
      model_tokens: 7,
      telemetry_records: 0,
    });

    expect(tokenUsageTotalsFromRow(undefined)).toEqual({
      total: 0,
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      reasoning: 0,
    });
    expect(
      tokenUsageTotalsFromRow({
        total: '10',
        input: 4n,
        cacheRead: 1,
        cacheWrite: null,
        output: '5',
        reasoning: 0,
      }),
    ).toEqual({ total: 10, input: 4, cacheRead: 1, cacheWrite: 0, output: 5, reasoning: 0 });
  });
});
