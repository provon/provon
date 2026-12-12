import type { BlobStore } from '@provon/observability/blob-store';
import {
  gatewayNormalizedTraceTelemetry,
  gatewayTraceSpanInputs,
} from '@provon/gateway/telemetry/spans';
import type { GatewayTelemetryInput } from '@provon/gateway/telemetry/types';
import type { ProjectActivationStore } from '@provon/tenancy/workspace-store';
import { TraceAttachmentExternalizer } from '@provon/observability/trace/attachments';
import type { TraceSummaryMaterializationQueue } from '@provon/observability/trace-summary/materialization';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import type { OTelSpan, OTelSpanInput } from '@provon/telemetry-schema';
import type { TraceStore } from '@provon/observability/trace/store';
import type { TelemetrySpanMetering } from '../bindings/telemetry-metering.js';
import { commitGatewayTelemetryRecords } from './telemetry-commit.js';
import type { GatewayTelemetrySinkWrite } from './telemetry-sink.js';

export interface WriteGatewayTelemetryInput {
  write: GatewayTelemetrySinkWrite;
  traceStore: TraceStore;
  telemetryMetering?: TelemetrySpanMetering;
  blobStore?: BlobStore;
  projectActivationStore?: ProjectActivationStore;
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
}

export async function writeGatewayTelemetry(input: WriteGatewayTelemetryInput): Promise<void> {
  const projectId = input.write.telemetry.request.project;
  const requestSpans = await prepareGatewayTraceSpans({
    telemetry: input.write.telemetry,
    attemptSpans: input.write.attemptSpans,
    ...(input.blobStore ? { blobStore: input.blobStore } : {}),
  });
  const spans =
    input.write.extraSpans && input.write.extraSpans.length > 0
      ? [...requestSpans, ...input.write.extraSpans]
      : requestSpans;
  const normalizedTraceTelemetry = gatewayNormalizedTraceTelemetry({
    projectId,
    requestId: input.write.telemetry.request.id,
    spans,
  });
  await commitGatewayTelemetryRecords({
    origin: input.write.origin,
    organizationId: input.write.organizationId,
    projectId,
    traceId: input.write.telemetry.request.traceId,
    startedAtMs: input.write.telemetry.startedAtMs,
    activatedAtMs: input.write.telemetry.endedAtMs,
    preparedSpans: normalizedTraceTelemetry.spans.map(prepareNormalizedTelemetrySpanForWrite),
    meteredSpans: normalizedTraceTelemetry.spans,
    traceStore: input.traceStore,
    telemetryMetering: input.telemetryMetering,
    projectActivationStore: input.projectActivationStore,
    traceSummaryMaterializationQueue: input.traceSummaryMaterializationQueue,
  });
}

export async function prepareGatewayTraceSpans(input: {
  telemetry: GatewayTelemetryInput;
  attemptSpans: OTelSpan[];
  blobStore?: BlobStore;
}): Promise<OTelSpan[]> {
  const projectId = input.telemetry.request.project;
  const attachmentExternalizer = new TraceAttachmentExternalizer({ blobStore: input.blobStore });
  return Promise.all(
    gatewayTraceSpanInputs(input.telemetry, input.attemptSpans).map(async (span) =>
      normalizeTelemetrySpan(
        (await attachmentExternalizer.externalizeSpan(projectId, span)) as OTelSpanInput,
      ),
    ),
  );
}
