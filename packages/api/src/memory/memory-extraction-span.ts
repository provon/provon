import type { AttributeValue, OTelSpan } from '@provon/telemetry-schema';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import type { TraceStore } from '@provon/observability/trace/store';
import type { MemoryConversationResult } from './memory-extraction.js';

/**
 * Observability for one memory extraction run, attached to the source
 * conversation trace as an INTERNAL span.
 *
 * The span follows the neutral `conversation_analysis_run` envelope (so the
 * existing analysis-run projection can list it under `memory_extraction`) and
 * carries the screening structure in `provon.memory.*` attributes: whether the
 * cheap screen ran, the relevance decision, the model refs, and every skip
 * reason. This is telemetry only — it never changes the extraction decision or
 * persists a second copy of memories.
 */

export const MEMORY_EXTRACTION_JOB_KIND = 'memory_extraction';
export const MEMORY_EXTRACTION_SPAN_NAME = 'provon.memory.extraction';

export type MemoryExtractionRunStatus = 'completed' | 'skipped' | 'failed';

export interface MemoryExtractionSpanRecord {
  projectId: string;
  conversationId: string;
  /** Source traces the conversation was observed on; one span is written per trace. */
  traceIds: readonly string[];
  result: MemoryConversationResult;
  startedAt: number;
  finishedAt: number;
  /** Gateway GenAI spans already reparented under the primary memory span. */
  modelSpans?: readonly OTelSpan[];
}

/** Minimal sink the recorder depends on; the TraceStore adapter is the production one. */
export interface MemoryExtractionSpanSink {
  record(record: MemoryExtractionSpanRecord): Promise<void>;
}

export function memoryExtractionRunStatus(
  result: MemoryConversationResult,
): MemoryExtractionRunStatus {
  if (result.skipped.some((reason) => reason.startsWith('model_error:'))) return 'failed';
  if (
    result.skipped.includes('evidence_missing') ||
    result.skipped.includes('evidence_too_short') ||
    result.skipped.includes('model_not_configured')
  ) {
    return 'skipped';
  }
  // filtered_irrelevant / filter_error / filter_parse_error are normal,
  // fail-open outcomes: the pipeline ran correctly.
  return 'completed';
}

/** Primary human-readable skip reason for the neutral analysis envelope. */
export function memoryExtractionSkipReason(
  result: MemoryConversationResult,
  status: MemoryExtractionRunStatus,
): string | null {
  if (status === 'failed') {
    return result.skipped.find((reason) => reason.startsWith('model_error:')) ?? 'model_error';
  }
  if (status === 'skipped') {
    return (
      result.skipped.find((reason) =>
        ['evidence_missing', 'evidence_too_short', 'model_not_configured'].includes(reason),
      ) ??
      result.skipped[0] ??
      null
    );
  }
  if (result.skipped.includes('filtered_irrelevant')) return 'filtered_irrelevant';
  if (result.skipped.includes('filter_parse_error')) return 'filter_parse_error';
  if (result.skipped.includes('filter_error')) return 'filter_error';
  return null;
}

/**
 * Deterministic 16-hex span id for one conversation on one trace. Replay of
 * the same settled traces replaces the same span (append is insert-or-replace),
 * so materialization retries do not accumulate duplicate observability spans.
 */
export function hashMemoryExtractionSpanId(conversationId: string, traceId: string): string {
  const input = `memory-extraction|${conversationId}|${traceId}`;
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
}

export function buildMemoryExtractionSpan(input: {
  conversationId: string;
  traceId: string;
  parentSpanId: string | null;
  result: MemoryConversationResult;
  startedAt: number;
  finishedAt: number;
}): OTelSpan {
  const { result } = input;
  const status = memoryExtractionRunStatus(result);
  const skipReason = memoryExtractionSkipReason(result, status);
  const extractionAttempted = !result.skipped.includes('filtered_irrelevant');
  const errorMessage =
    status === 'failed'
      ? (result.skipped.find((reason) => reason.startsWith('model_error:')) ??
        'memory extraction model failed')
      : null;

  const attributes = compactAttributes({
    // Neutral analysis-run envelope.
    'provon.derived.kind': 'conversation_analysis_run',
    'provon.analysis.job.id': `memory:${input.conversationId}`,
    'provon.analysis.job.kind': MEMORY_EXTRACTION_JOB_KIND,
    'provon.analysis.job.origin': 'automatic',
    'provon.analysis.job.attempt': 1,
    'provon.analysis.target.kind': 'conversation',
    'provon.analysis.target.id': input.conversationId,
    'provon.analysis.target.ids': [input.conversationId],
    'provon.analysis.status': status,
    'provon.analysis.skip_reason': skipReason,
    'provon.analysis.result_count': result.published,
    'provon.analysis.performed': true,
    // Memory-specific screening structure.
    'provon.memory.focus_points': result.focusPoints,
    'provon.memory.screening_model': result.screeningModel,
    'provon.memory.extraction_model': result.extractionModel,
    'provon.memory.screened': result.screened,
    'provon.memory.relevant': result.relevant,
    'provon.memory.extraction_attempted': extractionAttempted,
    'provon.memory.candidates': result.candidates,
    'provon.memory.published': result.published,
    'provon.memory.created': result.created,
    'provon.memory.updated': result.updated,
    'provon.memory.skip_reasons': result.skipped,
    'error.type': status === 'failed' ? 'memory_extraction_failed' : null,
    'exception.message': errorMessage,
  });

  return normalizeTelemetrySpan({
    user_id: null,
    conversation_id: input.conversationId,
    trace_id: input.traceId,
    span_id: hashMemoryExtractionSpanId(input.conversationId, input.traceId),
    parent_span_id: input.parentSpanId,
    name: MEMORY_EXTRACTION_SPAN_NAME,
    kind: 'INTERNAL',
    start_ms: input.startedAt,
    end_ms: Math.max(input.startedAt, input.finishedAt),
    status: status === 'failed' ? 'ERROR' : 'OK',
    attributes,
    resource_attributes: { 'service.name': 'provon' },
    scope_name: 'provon.memory',
    events: [],
  });
}

/**
 * Writes memory extraction spans through the runtime TraceStore. Parent lookup
 * is presentational: a failed root lookup must never lose the run telemetry, so
 * it fails soft with null parents.
 */
export class TraceStoreMemoryExtractionSpanSink implements MemoryExtractionSpanSink {
  constructor(private readonly traceStore: TraceStore) {}

  async record(record: MemoryExtractionSpanRecord): Promise<void> {
    const traceIds = [...new Set(record.traceIds.map((id) => id.trim()).filter(Boolean))];
    if (traceIds.length === 0) return;

    let rootSpanIds: ReadonlyMap<string, string | null> = new Map();
    try {
      rootSpanIds = await this.traceStore.getTraceRootSpanIds(record.projectId, traceIds);
    } catch {
      rootSpanIds = new Map();
    }

    const memorySpans = traceIds.map((traceId) =>
      buildMemoryExtractionSpan({
        conversationId: record.conversationId,
        traceId,
        parentSpanId: rootSpanIds.get(traceId) ?? null,
        result: record.result,
        startedAt: record.startedAt,
        finishedAt: record.finishedAt,
      }),
    );
    const prepared = [
      ...memorySpans.map(prepareNormalizedTelemetrySpanForWrite),
      // Gateway GenAI spans (model/tokens/cost) nested under the primary
      // memory span; the gateway already reparented them to that span id.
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
