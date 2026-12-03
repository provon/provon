import { describe, expect, it, vi } from 'vitest';
import type {
  CommitUsageFactsInput,
  CommitUsageFactsResult,
  MeteredUsageLedger,
} from '@provon/metering-store/usage/ledger';
import type { UsageFactSink } from '@provon/telemetry-store/usage/usage-fact-sink';
import { WarehouseUsageRecorder, buildRawUsageFactRows } from './warehouse-usage-recorder.js';
import type { MeteredUsageFactInput } from '@provon/metering-store/usage/ledger';
import { hashMeteredUsageFactId } from '@provon/metering-store/usage/fact-id';

function fact(overrides: Partial<MeteredUsageFactInput> = {}): MeteredUsageFactInput {
  return {
    organizationId: 'org_1',
    projectId: 'p',
    meter: 'telemetry_records',
    meteredObjectId: 's1',
    usageUnits: 1,
    occurredAt: Date.UTC(2026, 0, 15),
    ...overrides,
  } as MeteredUsageFactInput;
}

function harness(commitResult?: Partial<CommitUsageFactsResult>, pendingFacts = [fact()]) {
  const commits: CommitUsageFactsInput[] = [];
  const ledger = {
    commitUsageFacts: vi.fn(async (input: CommitUsageFactsInput) => {
      commits.push(input);
      return { committed: true, factsCommitted: input.facts.length, ...commitResult };
    }),
    listPendingUsageFacts: vi.fn(async () =>
      pendingFacts.map((fact) => ({
        id: hashMeteredUsageFactId(fact),
        fact,
        recordedAt: 700,
      })),
    ),
    acknowledgeUsageFacts: vi.fn(async () => undefined),
    recordUsageDeliveryAttempt: vi.fn(async () => undefined),
  } as unknown as MeteredUsageLedger;
  const appends: Parameters<UsageFactSink['appendUsageFacts']>[0][] = [];
  const sink: UsageFactSink = {
    appendUsageFacts: vi.fn(async (input) => {
      appends.push(input);
    }),
  };
  return { ledger, sink, commits, appends };
}

describe('WarehouseUsageRecorder', () => {
  it('commits aggregates before appending raw rows with per-fact sources', async () => {
    const order: string[] = [];
    const ledger = {
      commitUsageFacts: vi.fn(async () => {
        order.push('aggregate');
        return { committed: true, factsCommitted: 1 };
      }),
      listPendingUsageFacts: vi.fn(async () => [
        { id: hashMeteredUsageFactId(fact()), fact: fact(), recordedAt: 700 },
      ]),
      acknowledgeUsageFacts: vi.fn(async () => {
        order.push('ack');
      }),
      recordUsageDeliveryAttempt: vi.fn(async () => undefined),
    } as unknown as MeteredUsageLedger;
    const sink = {
      appendUsageFacts: vi.fn(async () => {
        order.push('raw');
      }),
    } as unknown as UsageFactSink;
    const recorder = new WarehouseUsageRecorder(ledger, sink);

    await recorder.commit({ facts: [fact()] });

    expect(order).toEqual(['aggregate', 'raw', 'ack']);
  });

  it('still appends raw rows when every aggregate marker already existed, so a prior raw failure converges', async () => {
    const { ledger, sink, appends } = harness({ committed: false, factsCommitted: 0 });
    const recorder = new WarehouseUsageRecorder(ledger, sink);

    const result = await recorder.commit({ facts: [fact()] });

    expect(result).toEqual({ committed: false, factsCommitted: 0 });
    // The raw sink is idempotent by per-fact key; re-append repairs an earlier
    // aggregate-ok/raw-failed split instead of dropping source-of-truth rows.
    expect(sink.appendUsageFacts).toHaveBeenCalledOnce();
    expect(appends[0]!.rows).toHaveLength(1);
  });

  it('forwards resolved period anchors to the aggregate commit', async () => {
    const { ledger, commits } = harness();
    const resolvePeriodStart = vi.fn(async () => Date.UTC(2026, 0, 9));
    const recorder = new WarehouseUsageRecorder(
      ledger,
      {
        appendUsageFacts: vi.fn(async () => undefined),
      } as unknown as UsageFactSink,
      { resolvePeriodStart, now: () => 500 },
    );

    await recorder.commit({
      facts: [fact()],
    });

    expect(commits[0]?.periodStart).toBe(Date.UTC(2026, 0, 9));
  });

  it('appends one raw source per fact so replays dedup in the warehouse', async () => {
    const { ledger, sink, appends } = harness(undefined, [fact(), fact({ meteredObjectId: 's2' })]);
    const recorder = new WarehouseUsageRecorder(ledger, sink, { now: () => 700 });
    await recorder.commit({ facts: [fact(), fact({ meteredObjectId: 's2' })] });

    const append = appends[0]!;
    expect(append.rows).toHaveLength(2);
    expect(append.sources).toEqual([
      expect.objectContaining({
        idempotencyKey: append.rows[0]!.id,
        firstRecordIndex: 0,
        recordCount: 1,
      }),
      expect.objectContaining({
        idempotencyKey: append.rows[1]!.id,
        firstRecordIndex: 0,
        recordCount: 1,
      }),
    ]);
    expect(append.rows[0]).toMatchObject({
      organization_id: 'org_1',
      project_id: 'p',
      meter: 'telemetry_records',
      metered_object_id: 's1',
      units: 1,
      occurred_at: Date.UTC(2026, 0, 15),
      recorded_at: 700,
    });
  });

  it('no-ops for empty facts', async () => {
    const { ledger, sink } = harness();
    const recorder = new WarehouseUsageRecorder(ledger, sink);
    expect(await recorder.commit({ facts: [] })).toEqual({
      committed: false,
      factsCommitted: 0,
    });
    expect(ledger.commitUsageFacts).not.toHaveBeenCalled();
  });

  it('does not acknowledge a failed warehouse append and can recover without the original commit', async () => {
    const { ledger, sink } = harness();
    vi.mocked(sink.appendUsageFacts).mockRejectedValueOnce(new Error('warehouse offline'));
    const recorder = new WarehouseUsageRecorder(ledger, sink);
    await expect(recorder.commit({ facts: [fact()] })).rejects.toThrow('receipts remain pending');
    expect(ledger.acknowledgeUsageFacts).not.toHaveBeenCalled();
    expect(await recorder.recoverPendingUsageFacts()).toEqual({ delivered: 1 });
    expect(ledger.commitUsageFacts).toHaveBeenCalledOnce();
    expect(ledger.acknowledgeUsageFacts).toHaveBeenCalledWith({
      ids: [hashMeteredUsageFactId(fact())],
    });
  });

  it('delivers the original persisted occurrence time and model attribution on retry', async () => {
    const original = fact({ occurredAt: Date.UTC(2026, 0, 1) });
    const { ledger, sink, appends } = harness({ committed: false, factsCommitted: 0 }, [original]);
    const recorder = new WarehouseUsageRecorder(ledger, sink);
    await recorder.commit({ facts: [fact()] });
    expect(appends[0]!.rows[0]!.occurred_at).toBe(original.occurredAt);
    expect(appends[0]!.rows[0]!.recorded_at).toBe(700);
  });

  it('leaves receipts recoverable when the warehouse succeeds but acknowledgement fails', async () => {
    const { ledger, sink } = harness();
    vi.mocked(ledger.acknowledgeUsageFacts).mockRejectedValueOnce(new Error('D1 unavailable'));
    const recorder = new WarehouseUsageRecorder(ledger, sink);
    await expect(recorder.commit({ facts: [fact()] })).rejects.toThrow('receipts remain pending');
    await recorder.recoverPendingUsageFacts();
    expect(sink.appendUsageFacts).toHaveBeenCalledTimes(2);
    expect(ledger.commitUsageFacts).toHaveBeenCalledOnce();
  });
});

describe('buildRawUsageFactRows', () => {
  it('projects token columns only for model_tokens facts', () => {
    const rows = buildRawUsageFactRows(
      [
        fact(),
        fact({
          meter: 'model_tokens',
          meteredObjectId: 'm1',
          usageUnits: 10,
          requestedModel: 'auto',
          resolvedModel: 'deepseek/deepseek-chat',
          tokenUsage: { input: 5, cacheRead: 2, cacheWrite: 1, output: 1, reasoning: 1 },
        }) as MeteredUsageFactInput,
      ],
      9,
    );
    expect(rows[0]).toMatchObject({
      input_tokens: null,
      meter: 'telemetry_records',
      requested_model: null,
      resolved_model: null,
    });
    expect(rows[1]).toMatchObject({
      meter: 'model_tokens',
      requested_model: 'auto',
      resolved_model: 'deepseek/deepseek-chat',
      units: 10,
      input_tokens: 5,
      cache_read_input_tokens: 2,
      cache_creation_input_tokens: 1,
      output_tokens: 1,
      reasoning_output_tokens: 1,
    });
  });
});
