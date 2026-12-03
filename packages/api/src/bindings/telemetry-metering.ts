/**
 * Post-save telemetry usage recording for external OTel ingest and Gateway
 * trace capture. Accepted records become neutral usage facts: aggregate
 * increments in the metering database plus raw rows in the telemetry
 * warehouse. Commercial deployments add the wallet debit on top of this
 * recorder; this neutral class owns no money state.
 */
import type { MeteredUsageFactInput } from '@provon/metering-store/usage/ledger';
import { UsageReplayExpiredError } from '@provon/metering-store/usage/receipts';
import {
  TELEMETRY_RECORDS_METER,
  assertTelemetrySegmentRange,
  telemetryRecordMeteredObjectId,
  telemetrySpanMeteredObjectId,
} from '@provon/metering-store/usage/telemetry-metered-object';
import {
  STORAGE_BYTE_DAYS_METER,
  logicalStoredByteLength,
  storageByteDays,
} from '@provon/metering-store/usage/storage-fact';
import type { OTelSpan } from '@provon/telemetry-schema';
import { WarehouseUsageRecorder } from './warehouse-usage-recorder.js';

/**
 * Trusted classification of a telemetry producer, set by the runtime from
 * provenance — never from span attributes, span kind, or anything the payload
 * can carry.
 */
export const TELEMETRY_FACT_PRODUCERS = [
  'gateway_capture',
  'otlp_ingest',
  'platform_internal',
] as const;

export type TelemetryFactProducer = (typeof TELEMETRY_FACT_PRODUCERS)[number];

export interface TelemetrySpanMeteringInput {
  organizationId: string;
  projectId: string;
  spans: readonly OTelSpan[];
  /** Immutable acceptance times aligned to spans, retained by the original job across retries. */
  recordAcceptedAt: readonly number[];
  producer: TelemetryFactProducer;
  /**
   * Whole-day retention window in effect at acceptance. When provided, each
   * accepted span additionally grants its logical byte storage as byte-days
   * (record count x retention window). Omit it (or null/0) when storage is not
   * metered.
   */
  retentionDays?: number | null;
}

export interface TelemetryIngestBatchInput {
  organizationId: string;
  projectId: string;
  signal: 'logs' | 'metrics';
  sources: readonly TelemetryAppendSourceLike[];
  /** Immutable acceptance times in flattened source order. */
  recordAcceptedAt: readonly number[];
  producer: TelemetryFactProducer;
  retentionDays?: number | null;
  /**
   * Logical UTF-8 byte size of every accepted record, aligned to the
   * flattened active-source order (`sources` with recordCount > 0, each
   * expanded by recordCount). Required together with a storage grant; when
   * omitted the recorder infers no storage rows for logs/metrics.
   */
  recordLogicalBytes?: readonly number[];
}

interface TelemetryAppendSourceLike {
  jobId?: string;
  idempotencyKey: string;
  firstRecordIndex: number;
  recordCount: number;
}

export interface TelemetryFactOutcome {
  status: 'accepted' | 'rejected' | 'exhausted';
  reason: string;
  acceptedCount: number;
}

export interface TelemetrySpanMetering {
  recordSpans(input: TelemetrySpanMeteringInput): Promise<TelemetryFactOutcome>;
}

export interface TelemetryIngestMetering extends TelemetrySpanMetering {
  recordBatch(input: TelemetryIngestBatchInput): Promise<TelemetryFactOutcome>;
}

/**
 * Neutral recorder. Facts are committed through the aggregate+raw
 * orchestration: the metering database holds the real-time accumulators and
 * the warehouse holds the per-record audit trail. `platform_internal` is
 * always free; a billable producer failure throws so the queue retries rather
 * than dropping accepted usage.
 */
export class TelemetryMeteringRecorder implements TelemetryIngestMetering {
  constructor(private readonly usage: WarehouseUsageRecorder) {}

  async recordSpans(input: TelemetrySpanMeteringInput): Promise<TelemetryFactOutcome> {
    try {
      return await this.recordSpanFacts(input);
    } catch (error) {
      if (error instanceof UsageReplayExpiredError) return rejectedReplay(error);
      throw error;
    }
  }

  async recordBatch(input: TelemetryIngestBatchInput): Promise<TelemetryFactOutcome> {
    try {
      return await this.recordBatchFacts(input);
    } catch (error) {
      if (error instanceof UsageReplayExpiredError) return rejectedReplay(error);
      throw error;
    }
  }

  private async recordSpanFacts(input: TelemetrySpanMeteringInput): Promise<TelemetryFactOutcome> {
    if (input.producer === 'platform_internal') return accepted(0);
    assertRecordAcceptedAt(input.recordAcceptedAt, input.spans.length);
    const spansByIdentity = new Map<string, { span: OTelSpan; acceptedAt: number }>();
    for (const [index, span] of input.spans.entries()) {
      const meteredObjectId = telemetrySpanMeteredObjectId(
        input.projectId,
        span.trace_id,
        span.span_id,
      );
      if (!spansByIdentity.has(meteredObjectId))
        spansByIdentity.set(meteredObjectId, { span, acceptedAt: input.recordAcceptedAt[index]! });
    }
    if (spansByIdentity.size === 0) return accepted(0);

    const telemetryFacts = [...spansByIdentity.entries()].map(([meteredObjectId, item]) =>
      telemetryFact(input.organizationId, input.projectId, meteredObjectId, item.acceptedAt),
    );
    const storageFacts = buildStorageFacts({
      organizationId: input.organizationId,
      projectId: input.projectId,
      items: [...spansByIdentity.entries()].map(([meteredObjectId, item]) => ({
        meteredObjectId,
        logicalBytes: logicalStoredByteLength(item.span),
        acceptedAt: item.acceptedAt,
      })),
      retentionDays: input.retentionDays,
    });

    await this.usage.commit({ facts: telemetryFacts });
    if (storageFacts.length > 0) await this.usage.commit({ facts: storageFacts });
    return accepted(telemetryFacts.length);
  }

  private async recordBatchFacts(input: TelemetryIngestBatchInput): Promise<TelemetryFactOutcome> {
    if (input.producer === 'platform_internal') return accepted(0);
    const active = input.sources.filter((source) => source.recordCount > 0);
    if (active.length === 0) return accepted(0);

    assertRecordAcceptedAt(
      input.recordAcceptedAt,
      active.reduce((sum, source) => sum + source.recordCount, 0),
    );
    let acceptedCount = 0;
    const facts: MeteredUsageFactInput[] = [];
    const logicalBytesBySource: number[] = [];
    for (const source of active) {
      assertTelemetrySegmentRange(source.firstRecordIndex, source.recordCount);
      for (let offset = 0; offset < source.recordCount; offset += 1) {
        const recordIndex = source.firstRecordIndex + offset;
        const meteredObjectId = telemetryRecordMeteredObjectId(
          input.signal,
          input.projectId,
          source.idempotencyKey,
          recordIndex,
        );
        facts.push(
          telemetryFact(
            input.organizationId,
            input.projectId,
            meteredObjectId,
            input.recordAcceptedAt[acceptedCount]!,
          ),
        );
        logicalBytesBySource.push(input.recordLogicalBytes?.[acceptedCount] ?? 0);
        acceptedCount += 1;
      }
    }

    if (input.retentionDays != null && input.retentionDays > 0) {
      if (!input.recordLogicalBytes || input.recordLogicalBytes.length !== acceptedCount) {
        throw new Error(
          `recordLogicalBytes must list one logical byte size per accepted record, got ${input.recordLogicalBytes?.length ?? 0} for ${acceptedCount} records`,
        );
      }
    }
    const storageFacts = buildStorageFacts({
      organizationId: input.organizationId,
      projectId: input.projectId,
      items: facts.map((fact, index) => ({
        meteredObjectId: fact.meteredObjectId,
        logicalBytes: logicalBytesBySource[index]!,
        acceptedAt: fact.occurredAt,
      })),
      retentionDays: input.retentionDays,
    });

    await this.usage.commit({ facts });
    if (storageFacts.length > 0) await this.usage.commit({ facts: storageFacts });
    return accepted(acceptedCount);
  }
}

function accepted(acceptedCount: number): TelemetryFactOutcome {
  return { status: 'accepted', reason: 'neutral metering committed', acceptedCount };
}

function rejectedReplay(error: UsageReplayExpiredError): TelemetryFactOutcome {
  return { status: 'rejected', reason: error.message, acceptedCount: 0 };
}

export function assertRecordAcceptedAt(times: readonly number[], count: number): void {
  if (
    !Array.isArray(times) ||
    times.length !== count ||
    times.some((time) => !Number.isSafeInteger(time) || time < 0)
  ) {
    throw new Error(
      `recordAcceptedAt must list one immutable acceptance time per accepted record (${count})`,
    );
  }
}

function telemetryFact(
  organizationId: string,
  projectId: string,
  meteredObjectId: string,
  occurredAt: number,
): MeteredUsageFactInput {
  return {
    organizationId,
    projectId,
    meter: TELEMETRY_RECORDS_METER,
    meteredObjectId,
    usageUnits: 1,
    occurredAt,
  };
}

interface StorageItem {
  meteredObjectId: string;
  logicalBytes: number;
  acceptedAt: number;
}

function buildStorageFacts(input: {
  organizationId: string;
  projectId: string;
  items: readonly StorageItem[];
  retentionDays?: number | null;
}): MeteredUsageFactInput[] {
  if (input.retentionDays == null || input.retentionDays <= 0) return [];
  const facts: MeteredUsageFactInput[] = [];
  for (const item of input.items) {
    const byteDays = storageByteDays({
      logicalBytes: item.logicalBytes,
      retentionDays: input.retentionDays,
    });
    if (byteDays > 0) {
      facts.push({
        organizationId: input.organizationId,
        projectId: input.projectId,
        meter: STORAGE_BYTE_DAYS_METER,
        meteredObjectId: item.meteredObjectId,
        usageUnits: byteDays,
        occurredAt: item.acceptedAt,
      });
    }
  }
  return facts;
}
