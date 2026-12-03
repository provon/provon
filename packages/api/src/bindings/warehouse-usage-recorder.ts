import type {
  CommitUsageFactsResult,
  MeteredUsageFactInput,
  PendingUsageFact,
} from '@provon/metering-store/usage/ledger';
import type { MeteredUsageLedger } from '@provon/metering-store/usage/ledger';
import { hashMeteredUsageFactId } from '@provon/metering-store/usage/fact-id';
import type { UsageFactSink } from '@provon/telemetry-store/usage/usage-fact-sink';
import type { RawUsageFactRow } from '@provon/telemetry-store/usage/usage-fact-row';
import { MODEL_TOKENS_METER } from '@provon/metering-store/usage/model-token-fact';

export interface WarehouseUsageCommitInput {
  readonly facts: readonly MeteredUsageFactInput[];
  /** Explicit period anchor; the recorder's resolver is used when omitted. */
  readonly periodStart?: number;
}

export interface WarehouseUsageRecorderOptions {
  /** Commercial deployments resolve the organization billing-cycle anchor here. */
  readonly resolvePeriodStart?: (
    organizationId: string,
  ) => Promise<number | undefined> | number | undefined;
  readonly now?: () => number;
}

/**
 * Commit receipts and aggregate increments together, then deliver the original
 * receipt payloads to the warehouse. Failed appends or acknowledgments retain
 * a durable backlog that scheduled maintenance can drain without the caller.
 */
export class WarehouseUsageRecorder {
  constructor(
    private readonly aggregateLedger: MeteredUsageLedger,
    private readonly rawSink: UsageFactSink,
    private readonly options: WarehouseUsageRecorderOptions = {},
  ) {}

  async commit(input: WarehouseUsageCommitInput): Promise<CommitUsageFactsResult> {
    const facts = input.facts;
    if (facts.length === 0) return { committed: false, factsCommitted: 0 };
    const organizationId = facts[0]!.organizationId;
    const periodStart =
      input.periodStart ?? (await this.options.resolvePeriodStart?.(organizationId)) ?? undefined;

    const result = await this.aggregateLedger.commitUsageFacts({
      facts,
      ...(periodStart !== undefined ? { periodStart } : {}),
    });

    const ids = [...new Set(facts.map(hashMeteredUsageFactId))];
    for (let offset = 0; offset < ids.length; offset += 100) {
      const pending = await this.aggregateLedger.listPendingUsageFacts({
        ids: ids.slice(offset, offset + 100),
        limit: 100,
      });
      await this.deliver(pending);
    }
    return result;
  }

  /** Bounded scheduled recovery. It never re-increments aggregates or re-rates a fact. */
  async recoverPendingUsageFacts(limit = 100): Promise<{ delivered: number }> {
    if (!Number.isSafeInteger(limit) || limit <= 0)
      throw new Error('Usage recovery limit must be positive');
    const pending = await this.aggregateLedger.listPendingUsageFacts({ limit });
    return { delivered: await this.deliver(pending) };
  }

  private async deliver(pending: readonly PendingUsageFact[]): Promise<number> {
    const byOrganization = new Map<string, PendingUsageFact[]>();
    for (const receipt of pending) {
      const group = byOrganization.get(receipt.fact.organizationId) ?? [];
      group.push(receipt);
      byOrganization.set(receipt.fact.organizationId, group);
    }
    const errors: unknown[] = [];
    let delivered = 0;
    for (const [organizationId, receipts] of byOrganization) {
      try {
        await this.aggregateLedger.recordUsageDeliveryAttempt({
          ids: receipts.map((receipt) => receipt.id),
          ...(this.options.now ? { now: this.options.now() } : {}),
        });
        await this.rawSink.appendUsageFacts({
          organizationId,
          rows: receipts.flatMap((receipt) =>
            buildRawUsageFactRows([receipt.fact], receipt.recordedAt),
          ),
          // A fact is its own immutable one-record source. Its source offset
          // stays zero even when the transport batch is reordered or split.
          sources: receipts.map((receipt) => ({
            jobId: 'usage-fact',
            idempotencyKey: receipt.id,
            firstRecordIndex: 0,
            recordCount: 1,
          })),
        });
        await this.aggregateLedger.acknowledgeUsageFacts({
          ids: receipts.map((receipt) => receipt.id),
          ...(this.options.now ? { now: this.options.now() } : {}),
        });
        delivered += receipts.length;
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0)
      throw new AggregateError(errors, 'Usage warehouse delivery failed; receipts remain pending');
    return delivered;
  }
}

/** Project neutral usage facts into warehouse raw rows (snake_case). */
export function buildRawUsageFactRows(
  facts: readonly MeteredUsageFactInput[],
  recordedAt: number,
): RawUsageFactRow[] {
  return facts.map((fact) => {
    const isTokenFact = fact.meter === MODEL_TOKENS_METER;
    return {
      id: hashMeteredUsageFactId({
        organizationId: fact.organizationId,
        meter: fact.meter,
        meteredObjectId: fact.meteredObjectId,
      }),
      organization_id: fact.organizationId,
      project_id: fact.projectId,
      meter: fact.meter,
      metered_object_id: fact.meteredObjectId,
      units: fact.usageUnits,
      requested_model: isTokenFact ? fact.requestedModel : null,
      resolved_model: isTokenFact ? fact.resolvedModel : null,
      input_tokens: isTokenFact ? fact.tokenUsage.input : null,
      cache_read_input_tokens: isTokenFact ? fact.tokenUsage.cacheRead : null,
      cache_creation_input_tokens: isTokenFact ? fact.tokenUsage.cacheWrite : null,
      output_tokens: isTokenFact ? fact.tokenUsage.output : null,
      reasoning_output_tokens: isTokenFact ? fact.tokenUsage.reasoning : null,
      occurred_at: fact.occurredAt,
      recorded_at: recordedAt,
    };
  });
}
