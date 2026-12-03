import type { OTelSpan } from '@provon/telemetry-schema';
import type { ProjectActivationStore } from '@provon/tenancy/workspace-store';
import type { PreparedSpanWrite, TraceStore } from '@provon/observability/trace/store';
import type { TelemetryAppendSource } from '@provon/observability/telemetry-append';
import { eventDateFromMs } from '@provon/observability/event-date';
import {
  isTraceSummaryMaterializer,
  type TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';
import type {
  TelemetryFactOutcome,
  TelemetryFactProducer,
  TelemetrySpanMetering,
} from '../bindings/telemetry-metering.js';
import type { GatewayTelemetrySinkWrite } from './telemetry-sink.js';

/**
 * Map the trusted Gateway queue origin onto the telemetry fact producer. The
 * origin is set by the runtime caller and survives the queue verbatim; span
 * attributes can never influence this mapping.
 */
export function telemetryFactProducerFromGatewayOrigin(
  origin: GatewayTelemetrySinkWrite['origin'],
): TelemetryFactProducer {
  return origin === 'gateway' ? 'gateway_capture' : 'platform_internal';
}

/**
 * Shared persistence tail for already-normalized Gateway request telemetry.
 *
 * The sequence is deliberately narrow: persist prepared spans, delegate to the
 * single injected {@link TelemetrySpanMetering} seam (the caller classifies the
 * trusted producer; the adapter owns first-write period and exactly-once
 * billing), record project activation, and mark the trace summary dirty. Producers keep their own
 * capture, staging, retry, and response-sampling differences; this module only
 * removes the duplicated ordering guarantees across the direct request writer,
 * the Node background consumer, and the Cloudflare queue consumer.
 *
 * The fact is emitted only after `appendSpans` resolves. A transient failure in
 * the fact service throws, so the caller leaves the message un-acked; replay
 * re-runs the same store and fact writes, both idempotent on their stable keys.
 */
export interface CommitGatewayTelemetryRecordsInput {
  origin: GatewayTelemetrySinkWrite['origin'];
  organizationId: string;
  projectId: string;
  traceId: string;
  startedAtMs: number;
  activatedAtMs: number;
  /** Records handed to the trace store after normalization and preparation. */
  preparedSpans: PreparedSpanWrite[];
  /** Normalized spans used by the fact service; identity comes from here. */
  meteredSpans: readonly OTelSpan[];
  traceStore: TraceStore;
  /** Shared post-save span metering seam; undefined skips billing (local/dev only). */
  telemetryMetering?: TelemetrySpanMetering;
  projectActivationStore?: ProjectActivationStore;
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  /** Queue provenance; only async producers carry idempotent source ranges. */
  appendSources?: readonly TelemetryAppendSource[];
  /**
   * Project retention window in whole days. When provided, the fact service
   * additionally grants logical storage byte-days; omit when storage is not
   * metered by this deployment.
   */
  retentionDays?: number | null;
}

export async function commitGatewayTelemetryRecords(
  input: CommitGatewayTelemetryRecordsInput,
): Promise<TelemetryFactOutcome | undefined> {
  const appendOptions =
    input.appendSources && input.appendSources.length > 0
      ? { sources: input.appendSources }
      : undefined;
  await input.traceStore.appendSpans(input.projectId, input.preparedSpans, appendOptions);

  // Single shared seam: the caller classifies the trusted producer
  // (platform_internal stays free). Non-throwing outcomes
  // (accepted/rejected/exhausted) mean the job is acked downstream.
  const factOutcome = input.telemetryMetering
    ? await input.telemetryMetering.recordSpans({
        producer: telemetryFactProducerFromGatewayOrigin(input.origin),
        organizationId: input.organizationId,
        projectId: input.projectId,
        spans: input.meteredSpans,
        recordAcceptedAt: input.meteredSpans.map(() => input.startedAtMs),
        ...(input.retentionDays != null ? { retentionDays: input.retentionDays } : {}),
      })
    : undefined;

  await input.projectActivationStore?.markProjectActivated({
    projectId: input.projectId,
    activatedAt: input.activatedAtMs,
  });

  if (input.traceSummaryMaterializationQueue) {
    await input.traceSummaryMaterializationQueue.requestTraceSummaryMaterialization(
      input.projectId,
      [{ traceId: input.traceId, eventDate: eventDateFromMs(input.startedAtMs) }],
    );
    return factOutcome;
  }
  if (isTraceSummaryMaterializer(input.traceStore)) {
    await input.traceStore.materializeSummariesForTraceIds(input.projectId, [input.traceId]);
  }
  return factOutcome;
}
