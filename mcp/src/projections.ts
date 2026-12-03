import type {
  FindingListItemRow,
  FindingOccurrenceRow,
  FindingRow,
  TraceOverviewRow,
  TraceSummaryRow,
} from './client.js';

export interface TraceToolSummary {
  traceId: string;
  rootSpanName: string;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  spanCount: number;
  errorSpanCount: number;
  status: string;
  conversationId: string | null;
  userId: string | null;
  models: string[];
  providers: string[];
  totalTokens: number;
  totalCostUsd: number;
  inputPreview: string | null;
  outputPreview: string | null;
}

export interface TraceToolDetail {
  summary: NonNullable<TraceOverviewRow['summary']>;
  spans: Array<{
    spanId: string;
    parentSpanId: string | null;
    name: string;
    kind: string;
    startMs: number;
    endMs: number;
    status: unknown;
    totalCostUsd: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    modelId: string | null;
    providerName: string | null;
  }>;
  truncated: boolean;
}

export interface FindingToolSummary {
  id: string;
  title: string;
  summary: string | null;
  severity: string;
  score: number;
  confidence: number;
  categoryKey: string;
  reviewStatus: string;
  resolutionStatus: string;
  firstSeenAt: number;
  lastSeenAt: number;
  occurrenceCount: number;
}

export interface FindingToolDetail extends FindingToolSummary {
  rootCauseSummary: string | null;
  suggestedFix: string | null;
  admissionSource: string;
  evidenceRefs: unknown[];
  conversationOccurrences: Array<{
    conversationId: string;
    latestTraceId: string | null;
    detectionCount: number;
    lastDetectedAt: number;
  }>;
  metadata: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export function projectTraceSummary(row: TraceSummaryRow): TraceToolSummary {
  return {
    traceId: row.trace_id,
    rootSpanName: row.root_span_name,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    spanCount: row.span_count,
    errorSpanCount: row.error_span_count,
    status: row.status,
    conversationId: row.conversation_id,
    userId: row.user_id,
    models: row.models,
    providers: row.providers,
    totalTokens: row.total_tokens,
    totalCostUsd: row.total_cost_usd,
    inputPreview: row.input_preview,
    outputPreview: row.output_preview,
  };
}

export function projectTraceDetail(row: TraceOverviewRow): TraceToolDetail | null {
  if (!row.summary) return null;
  return {
    summary: row.summary,
    spans: row.spanSummaries.map((span) => ({
      spanId: span.spanId,
      parentSpanId: span.parentSpanId,
      name: span.name,
      kind: span.kind,
      startMs: span.startMs,
      endMs: span.endMs,
      status: span.status,
      totalCostUsd: span.totalCostUsd,
      inputTokens: span.inputTokens,
      outputTokens: span.outputTokens,
      modelId: span.modelId,
      providerName: span.providerName,
    })),
    truncated: row.hasMoreSpans === true,
  };
}

export function projectFindingSummary(row: FindingListItemRow): FindingToolSummary {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    severity: row.severity,
    score: row.diagnosticScore,
    confidence: row.diagnosticConfidence,
    categoryKey: row.categoryKey,
    reviewStatus: row.reviewStatus,
    resolutionStatus: row.resolutionStatus,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    occurrenceCount: row.conversationOccurrences.reduce(
      (total, occurrence) => total + occurrenceDetectionCount(occurrence),
      0,
    ),
  };
}

export function projectFindingDetail(row: FindingRow): FindingToolDetail {
  return {
    ...projectFindingSummary(row),
    rootCauseSummary: row.rootCauseSummary,
    suggestedFix: row.suggestedFix,
    admissionSource: row.admissionSource,
    evidenceRefs: row.evidence,
    conversationOccurrences: row.conversationOccurrences.map((occurrence) => ({
      conversationId: occurrence.conversationId,
      latestTraceId: occurrence.latestTraceId,
      detectionCount: occurrenceDetectionCount(occurrence),
      lastDetectedAt: occurrenceLastDetectedAt(occurrence),
    })),
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function occurrenceDetectionCount(occurrence: FindingOccurrenceRow): number {
  return occurrence.trimmedDetectionCount + occurrence.detectionTimestamps.length;
}

function occurrenceLastDetectedAt(occurrence: FindingOccurrenceRow): number {
  return occurrence.detectionTimestamps.at(-1) ?? 0;
}
