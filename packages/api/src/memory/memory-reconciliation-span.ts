import type { AttributeValue, OTelSpan } from '@provon/telemetry-schema';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import type { TraceStore } from '@provon/observability/trace/store';
import type { MemoryReconciliationResult } from './memory-reconciliation.js';

/**
 * Observability for one applied memory reconciliation run, attached to the
 * newest evidence conversation's trace as an INTERNAL span on the neutral
 * `conversation_analysis_run` envelope. Dry runs and runs without a trace do
 * not emit spans; this is telemetry only and never changes the reconciliation
 * decision or persists a second copy of memories.
 */

export const MEMORY_RECONCILIATION_JOB_KIND = 'memory_reconciliation';
export const MEMORY_RECONCILIATION_SPAN_NAME = 'provon.memory.reconciliation';

export interface MemoryReconciliationSpanRecord {
  projectId: string;
  conversationId: string | null;
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  result: MemoryReconciliationResult;
  startedAt: number;
  finishedAt: number;
  modelSpans?: readonly OTelSpan[];
}

export interface MemoryReconciliationSpanSink {
  record(record: MemoryReconciliationSpanRecord): Promise<void>;
}

/**
 * Deterministic 16-hex span id for one reconciliation run on one trace. The
 * run start time makes repeated runs distinct while remaining reproducible
 * from the retry inputs.
 */
export function hashMemoryReconciliationSpanId(
  projectId: string,
  traceId: string,
  startedAt: number,
): string {
  const input = `memory-reconciliation|${projectId}|${traceId}|${startedAt}`;
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= BigInt(input.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
}

export function buildMemoryReconciliationSpan(
  record: Omit<MemoryReconciliationSpanRecord, 'modelSpans'>,
): OTelSpan {
  const { result } = record;
  const failure = result.skipped.find((reason) => reason.startsWith('model_error:'));
  const skipReason =
    result.status === 'failed'
      ? (failure ?? 'memory_reconciliation_failed')
      : result.status === 'skipped'
        ? (result.skipped[0] ?? null)
        : null;
  const attributes = compactAttributes({
    // Neutral analysis-run envelope.
    'provon.derived.kind': 'conversation_analysis_run',
    'provon.analysis.job.id': `memory-reconcile:${record.projectId}`,
    'provon.analysis.job.kind': MEMORY_RECONCILIATION_JOB_KIND,
    'provon.analysis.job.origin': 'on_demand',
    'provon.analysis.job.attempt': 1,
    'provon.analysis.target.kind': 'project',
    'provon.analysis.target.id': record.projectId,
    'provon.analysis.target.ids': [record.projectId],
    'provon.analysis.status': result.status,
    'provon.analysis.skip_reason': skipReason,
    'provon.analysis.result_count': result.created + result.updated + result.archived,
    'provon.analysis.performed': true,
    'provon.analysis.window_start_ms': result.windowStartMs,
    'provon.analysis.window_end_ms': result.windowEndMs,
    // Reconciliation-specific outcome.
    'provon.memory.focus_points': result.focusPoints,
    'provon.memory.model_ref': result.modelRef,
    'provon.memory.conversations': result.conversations,
    'provon.memory.memories_considered': result.memoriesConsidered,
    'provon.memory.memories_truncated': result.memoriesTruncated,
    'provon.memory.operations': result.operations.length,
    'provon.memory.created': result.created,
    'provon.memory.updated': result.updated,
    'provon.memory.archived': result.archived,
    'provon.memory.skip_reasons': result.skipped,
    'error.type': result.status === 'failed' ? 'memory_reconciliation_failed' : null,
    'exception.message': failure ?? null,
  });
  return normalizeTelemetrySpan({
    user_id: null,
    conversation_id: record.conversationId,
    trace_id: record.traceId,
    span_id: record.spanId,
    parent_span_id: record.parentSpanId,
    name: MEMORY_RECONCILIATION_SPAN_NAME,
    kind: 'INTERNAL',
    start_ms: record.startedAt,
    end_ms: Math.max(record.startedAt, record.finishedAt),
    status: result.status === 'failed' ? 'ERROR' : 'OK',
    attributes,
    resource_attributes: { 'service.name': 'provon' },
    scope_name: 'provon.memory',
    events: [],
  });
}

/**
 * Writes reconciliation spans through the runtime TraceStore. Parent lookup is
 * presentational: a failed root lookup must never lose the run telemetry, so
 * it fails soft with a null parent.
 */
export class TraceStoreMemoryReconciliationSpanSink implements MemoryReconciliationSpanSink {
  constructor(private readonly traceStore: TraceStore) {}

  async record(record: MemoryReconciliationSpanRecord): Promise<void> {
    let parentSpanId = record.parentSpanId;
    if (!parentSpanId) {
      try {
        const roots = await this.traceStore.getTraceRootSpanIds(record.projectId, [record.traceId]);
        parentSpanId = roots.get(record.traceId) ?? null;
      } catch {
        parentSpanId = null;
      }
    }
    const prepared = [
      prepareNormalizedTelemetrySpanForWrite(
        buildMemoryReconciliationSpan({ ...record, parentSpanId }),
      ),
      ...(record.modelSpans ?? []).map(prepareNormalizedTelemetrySpanForWrite),
    ];
    await this.traceStore.appendSpans(record.projectId, prepared);
  }
}

function compactAttributes(
  input: Record<string, AttributeValue | null | undefined>,
): Record<string, AttributeValue> {
  return Object.fromEntries(
    Object.entries(input).filter((entry): entry is [string, AttributeValue] => entry[1] != null),
  );
}
