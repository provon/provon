import type { DiagnosticRunTask } from '@provon/api/diagnostics/tasks';
import type {
  DiagnosticRunRecorder,
  DiagnosticRunRecord,
} from '@provon/api/diagnostics/run-record';
import { hashAnalysisSpanId, hashAnalysisTargetKey } from '@provon/diagnostics/identities';
import { type AttributeValue, type OTelSpan } from '@provon/telemetry-schema';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import type { TraceStore } from '@provon/observability/trace/store';

/** Persists diagnostic execution outcomes as spans on their source traces. */
export class TraceStoreDiagnosticRunRecorder implements DiagnosticRunRecorder {
  constructor(private readonly traceStore: TraceStore) {}

  async record(input: DiagnosticRunRecord): Promise<void> {
    const traceIds = normalizedIds(input.traceIds);
    if (traceIds.length === 0) return;
    // Parent linkage is presentational: a failed root lookup must never lose
    // the run telemetry itself, so fail soft with null parents for every trace.
    let rootSpanIds: ReadonlyMap<string, string | null> = new Map();
    try {
      rootSpanIds = await this.traceStore.getTraceRootSpanIds(input.job.projectId, traceIds);
    } catch {
      rootSpanIds = new Map();
    }
    const spans = traceIds.map((traceId) =>
      diagnosticsRunSpan({
        ...input,
        traceId,
        parentSpanId: rootSpanIds.get(traceId) ?? null,
      }),
    );
    await this.traceStore.appendSpans(
      input.job.projectId,
      spans.map(prepareNormalizedTelemetrySpanForWrite),
    );
  }
}

function diagnosticsRunSpan(
  input: DiagnosticRunRecord & {
    traceId: string;
    parentSpanId: string | null;
  },
): OTelSpan {
  const target = analysisTarget(input.job);
  const errorMessage = input.errorMessage?.slice(0, 2_000) ?? null;
  const domainAttributes = Object.fromEntries(
    Object.entries(input.attributes ?? {}).map(([key, value]) => [
      `provon.analysis.${key}`,
      value satisfies AttributeValue,
    ]),
  );
  const attributes = compactAttributes({
    'provon.derived.kind': 'conversation_analysis_run',
    'provon.analysis.job.id': input.job.id,
    'provon.analysis.job.kind': input.job.kind,
    'provon.analysis.job.revision': input.job.revision,
    'provon.analysis.job.origin': input.job.origin,
    'provon.analysis.job.attempt': input.attempt,
    'provon.analysis.target.kind': target.kind,
    'provon.analysis.target.id': target.id,
    'provon.analysis.target.ids': target.ids,
    'provon.analysis.status': input.status,
    'provon.analysis.skip_reason': input.skipReason ?? null,
    'provon.analysis.result_count': input.resultCount,
    'provon.analysis.performed': input.analysisPerformed,
    ...domainAttributes,
    'error.type': input.status === 'failed' ? 'conversation_analysis_failed' : null,
    'exception.message': errorMessage,
  });
  return normalizeTelemetrySpan({
    user_id: null,
    conversation_id: input.job.conversationId,
    trace_id: input.traceId,
    span_id: hashAnalysisSpanId(input.job.id, input.traceId, String(input.attempt)),
    parent_span_id: input.parentSpanId,
    name: 'provon.diagnostic.rule.run',
    kind: 'INTERNAL',
    start_ms: input.startedAt,
    end_ms: Math.max(input.startedAt, input.finishedAt),
    status: input.status === 'failed' ? 'ERROR' : 'OK',
    attributes,
    resource_attributes: { 'service.name': 'provon' },
    scope_name: 'provon.diagnostics',
    events: [],
  });
}

/** Attributes the execution to its diagnostic rules. */
function analysisTarget(job: DiagnosticRunTask): { kind: string; id: string; ids: string[] } {
  const ids = normalizedIds(job.ruleIds);
  return { kind: 'rules', id: hashAnalysisTargetKey(ids), ids };
}

function compactAttributes(
  input: Record<string, AttributeValue | null | undefined>,
): Record<string, AttributeValue> {
  return Object.fromEntries(
    Object.entries(input).filter((entry): entry is [string, AttributeValue] => entry[1] != null),
  );
}

function normalizedIds(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}
