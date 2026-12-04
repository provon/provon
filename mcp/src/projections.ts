import type {
  ConversationSpanForestRow,
  ConversationSummaryRow,
  ConversationTrajectoryPageRow,
  ConversationTrajectoryTurnRow,
  DiagnosticRuleRow,
  FindingCausalRelationRow,
  FindingHandoffRow,
  FindingListItemRow,
  FindingOccurrenceRow,
  FindingReviewHistoryRow,
  FindingRow,
  FindingStatsRow,
  FindingWorkItemRow,
  GuardrailProfileRow,
  GuardrailStatsRow,
  ObservedUserSummaryRow,
  ProjectSummaryRow,
  TrajectoryContentRow,
  TrajectoryStepContentRefRow,
  TraceOverviewRow,
  TraceSpanRow,
  TraceStatsRow,
  TraceSummaryRow,
} from './client.js';

/** Preview text carried in list results; the full payload is available from `get_span`. */
export const TOOL_PREVIEW_MAX_CHARS = 400;

export type TraceStatus = 'ok' | 'error' | 'unknown';

export interface TraceToolSummary {
  traceId: string;
  rootSpanName: string;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  spanCount: number;
  errorSpanCount: number;
  status: TraceStatus;
  conversationId: string | null;
  userId: string | null;
  models: string[];
  providers: string[];
  totalTokens: number;
  totalCostUsd: number;
  inputPreview: string | null;
  outputPreview: string | null;
  guardrailHits: Record<string, number>;
}

export interface ConversationToolSummary {
  conversationId: string;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  traceCount: number;
  spanCount: number;
  errorSpanCount: number;
  status: TraceStatus;
  primaryUserId: string | null;
  userIds: string[];
  models: string[];
  totalTokens: number;
  totalCostUsd: number;
  inputPreview: string | null;
  outputPreview: string | null;
}

export interface TraceSpanToolSummary {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  startMs: number;
  endMs: number;
  status: TraceStatus;
  totalCostUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  modelId: string | null;
  providerName: string | null;
}

export interface TraceToolDetail {
  summary: NonNullable<TraceOverviewRow['summary']>;
  spans: TraceSpanToolSummary[];
  truncated: boolean;
  nextCursor: string | null;
  totalSpanCount: number | null;
}

export interface SpanContentTool {
  span: unknown;
  truncated: boolean;
  contentLimit: number;
}

export interface TraceStatsTool {
  startMs: number;
  endMs: number;
  bucketMs: number;
  buckets: Array<{
    bucketStartMs: number;
    traceCount: number;
    errorTraceCount: number;
  }>;
  issueCounts: {
    all: number;
    errors: number;
    guardrails: number;
  };
}

export interface ConversationToolDetail {
  conversationId: string;
  traceGroups: Array<{
    traceId: string;
    rootSpanId: string | null;
    rootSpanName: string;
    startedAt: number;
    turnNumber: number;
  }>;
  spans: TraceSpanToolSummary[];
  totalSpanCount: number;
  expectedSpanCount: number;
  spansTruncated: boolean;
  hasMoreTraces: boolean;
  nextCursor: string | null;
}

export interface GuardrailRuleToolSummary {
  rule: string;
  enabled: boolean;
  action: string;
  params?: Record<string, unknown>;
}

export interface GuardrailToolSummary {
  mode: string;
  parallelChecks: boolean | null;
  rules: GuardrailRuleToolSummary[];
}

export interface ConversationTrajectoryTool {
  turns: ConversationTrajectoryTurnRow[];
  traceGroups: Array<{
    traceId: string;
    rootSpanId: string | null;
    rootSpanName: string;
    startedAt: number;
    turnNumber: number;
  }>;
  spans: TraceSpanToolSummary[];
  totalSpanCount: number;
  spansTruncated: boolean;
  pagination: {
    limit: number;
    nextCursor: string | null;
    prevCursor: string | null;
  };
}

export interface TrajectoryContentToolStep {
  traceId: string;
  spanId: string;
  found: boolean;
  inputMessages: unknown[] | null;
  outputMessages: unknown[] | null;
}

export interface TrajectoryContentTool {
  steps: TrajectoryContentToolStep[];
  truncated: boolean;
  contentLimit: number;
}

export interface ObservedUserToolSummary {
  userId: string;
  firstSeenAt: number;
  lastSeenAt: number;
  traceCount: number;
  conversationCount: number;
  spanCount: number;
  errorSpanCount: number;
  status: TraceStatus;
  environments: string[];
  models: string[];
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  totalCostUsd: number;
}

export interface ProjectToolSummary {
  id: string;
  slug: string;
  name: string;
  role: string;
  activatedAt: number | null;
}

export interface FindingWorkItemToolSummary {
  provider: string;
  externalKey: string;
  url: string;
  status: string;
  syncStatus: string;
  lastError: string | null;
}

export interface FindingHandoffToolSummary {
  provider: string;
  status: string;
  workItemId: string | null;
  lastError: string | null;
}

export interface FindingToolSummary {
  id: string;
  title: string;
  summary: string | null;
  severity: string;
  score: number;
  confidence: number;
  categoryKey: string;
  categoryLabel: string;
  stage: string;
  reviewStatus: string;
  resolutionStatus: string;
  dismissalReason: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
  /** Number of distinct conversations in which the Finding was observed. */
  conversationCount: number;
  /** Total detection count across all recorded occurrences. */
  detectionCount: number;
  handoff: FindingHandoffToolSummary | null;
  workItem: FindingWorkItemToolSummary | null;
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
    lastDetectedAt: number | null;
  }>;
  reviewHistory: FindingReviewHistoryRow[];
  causalRelations: FindingCausalRelationRow[];
  metadata: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  reviewedAt: number | null;
  resolvedAt: number | null;
  regressedAt: number | null;
}

export interface DiagnosticRuleToolSummary {
  id: string;
  key: string;
  name: string;
  description: string;
  status: string;
  categoryKeys: string[];
  configuration?: Record<string, unknown>;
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
    status: normalizeTraceStatus(row.status),
    conversationId: row.conversation_id,
    userId: row.user_id,
    models: row.models,
    providers: row.providers,
    totalTokens: row.total_tokens,
    totalCostUsd: row.total_cost_usd,
    inputPreview: boundedPreview(row.input_preview),
    outputPreview: boundedPreview(row.output_preview),
    guardrailHits: row.guardrail_hits ?? {},
  };
}

export function projectConversationSummary(row: ConversationSummaryRow): ConversationToolSummary {
  return {
    conversationId: row.conversation_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    traceCount: row.trace_count,
    spanCount: row.span_count,
    errorSpanCount: row.error_span_count,
    status: normalizeTraceStatus(row.status),
    primaryUserId: row.primary_user_id,
    userIds: row.user_ids,
    models: row.models,
    totalTokens: row.total_tokens,
    totalCostUsd: row.total_cost_usd,
    inputPreview: boundedPreview(row.input_preview),
    outputPreview: boundedPreview(row.output_preview),
  };
}

export function projectGuardrailProfile(
  row: GuardrailProfileRow,
  includeParams = false,
): GuardrailToolSummary {
  return {
    mode: row.mode,
    parallelChecks: row.parallelChecks ?? null,
    rules: row.rules.map((rule) => ({
      rule: rule.rule,
      enabled: rule.enabled,
      action: rule.action,
      ...(includeParams && rule.params ? { params: rule.params } : {}),
    })),
  };
}

export function projectTraceDetail(row: TraceOverviewRow): TraceToolDetail | null {
  if (!row.summary) return null;
  return {
    summary: row.summary,
    spans: row.spanSummaries.map(projectSpanSummary),
    truncated: row.hasMoreSpans === true,
    nextCursor: row.nextSpanCursor ?? null,
    totalSpanCount: row.totalSpanCount ?? null,
  };
}

export function projectSpanSummary(span: TraceSpanRow): TraceSpanToolSummary {
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
    name: span.name,
    kind: span.kind,
    startMs: span.startMs,
    endMs: span.endMs,
    status: normalizeTraceStatus(span.status),
    totalCostUsd: span.totalCostUsd,
    inputTokens: span.inputTokens,
    outputTokens: span.outputTokens,
    modelId: span.modelId,
    providerName: span.providerName,
  };
}

export function projectSpanContent(span: unknown, contentLimit: number): SpanContentTool {
  const bounded = boundStrings(span, contentLimit);
  return {
    span: bounded.value,
    truncated: bounded.truncated,
    contentLimit,
  };
}

export function projectTraceStats(row: TraceStatsRow): TraceStatsTool {
  return {
    startMs: row.start_ms,
    endMs: row.end_ms,
    bucketMs: row.bucket_ms,
    buckets: row.buckets.map((bucket) => ({
      bucketStartMs: bucket.bucket_start_ms,
      traceCount: bucket.trace_count,
      errorTraceCount: bucket.error_trace_count,
    })),
    issueCounts: {
      all: row.issue_counts.all,
      errors: row.issue_counts.errors,
      guardrails: row.issue_counts.guardrails,
    },
  };
}

export function projectConversationDetail(row: ConversationSpanForestRow): ConversationToolDetail {
  return {
    conversationId: row.conversationId,
    traceGroups: row.traceGroups.map((group) => ({
      traceId: group.traceId,
      rootSpanId: group.rootSpanId,
      rootSpanName: group.rootSpanName,
      startedAt: group.startedAt,
      turnNumber: group.turnNumber,
    })),
    spans: row.spanSummaries.map(projectSpanSummary),
    totalSpanCount: row.totalSpanCount ?? row.spanSummaries.length,
    expectedSpanCount: row.expectedSpanCount ?? row.totalSpanCount ?? row.spanSummaries.length,
    spansTruncated: row.spansTruncated ?? false,
    hasMoreTraces: row.hasMoreTraces ?? false,
    nextCursor: row.nextCursor ?? null,
  };
}

export function projectConversationTrajectory(
  row: ConversationTrajectoryPageRow,
): ConversationTrajectoryTool {
  return {
    turns: row.turns,
    traceGroups: row.traceGroups.map((group) => ({
      traceId: group.traceId,
      rootSpanId: group.rootSpanId,
      rootSpanName: group.rootSpanName,
      startedAt: group.startedAt,
      turnNumber: group.turnNumber,
    })),
    spans: row.spanSummaries.map(projectSpanSummary),
    totalSpanCount: row.totalSpanCount,
    spansTruncated: row.spansTruncated,
    pagination: row.pagination,
  };
}

/** Resolve batch-loaded step content back to the caller's step order. */
export function projectTrajectoryContent(
  refs: readonly TrajectoryStepContentRefRow[],
  contents: Record<string, TrajectoryContentRow>,
  contentLimit: number,
): TrajectoryContentTool {
  const bounded = boundStrings(
    refs.map((ref) => {
      const key = trajectoryContentKey(ref.currentSpan.traceId, ref.currentSpan.spanId);
      const content = contents[key];
      return {
        traceId: ref.currentSpan.traceId,
        spanId: ref.currentSpan.spanId,
        found: content !== undefined,
        inputMessages: content?.input_messages ?? null,
        outputMessages: content?.output_messages ?? null,
      };
    }),
    contentLimit,
  );
  return {
    steps: bounded.value as TrajectoryContentToolStep[],
    truncated: bounded.truncated,
    contentLimit,
  };
}

export function projectObservedUserSummary(row: ObservedUserSummaryRow): ObservedUserToolSummary {
  return {
    userId: row.user_id,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    traceCount: row.trace_count,
    conversationCount: row.conversation_count,
    spanCount: row.span_count,
    errorSpanCount: row.error_span_count,
    status: normalizeTraceStatus(row.status),
    environments: row.environments,
    models: row.models,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    totalTokens: row.total_tokens,
    totalCostUsd: row.total_cost_usd,
  };
}

export function projectFindingStats(row: FindingStatsRow): FindingStatsRow {
  return {
    startMs: row.startMs,
    endMs: row.endMs,
    bucketMs: row.bucketMs,
    buckets: row.buckets.map((bucket) => ({
      bucketStartMs: bucket.bucketStartMs,
      findingCount: bucket.findingCount,
      highSeverityCount: bucket.highSeverityCount,
    })),
  };
}

export function projectGuardrailStats(row: GuardrailStatsRow): GuardrailStatsRow {
  return {
    range: row.range,
    rules: row.rules.map((rule) => ({
      pluginId: rule.pluginId,
      hitCount: rule.hitCount,
      traceCount: rule.traceCount,
    })),
  };
}

export function projectProjectSummary(row: ProjectSummaryRow): ProjectToolSummary {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    role: row.role,
    activatedAt: row.activatedAt,
  };
}

function trajectoryContentKey(traceId: string, spanId: string): string {
  return `${traceId}:${spanId}`;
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
    categoryLabel: row.categoryLabel,
    stage: row.stage,
    reviewStatus: row.reviewStatus,
    resolutionStatus: row.resolutionStatus,
    dismissalReason: row.dismissalReason,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    conversationCount: row.conversationOccurrences.length,
    detectionCount: row.conversationOccurrences.reduce(
      (total, occurrence) => total + occurrenceDetectionCount(occurrence),
      0,
    ),
    handoff: projectHandoff(row.handoff),
    workItem: projectWorkItem(row.workItem),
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
    reviewHistory: row.reviewHistory,
    causalRelations: row.causalRelations,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    reviewedAt: row.reviewedAt,
    resolvedAt: row.resolvedAt,
    regressedAt: row.regressedAt,
  };
}

export function projectDiagnosticRule(
  row: DiagnosticRuleRow,
  includeConfiguration = false,
): DiagnosticRuleToolSummary {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    status: row.status,
    categoryKeys: row.categoryKeys,
    ...(includeConfiguration && row.configuration ? { configuration: row.configuration } : {}),
  };
}

export function normalizeTraceStatus(value: string): TraceStatus {
  switch (value.toUpperCase()) {
    case 'OK':
      return 'ok';
    case 'ERROR':
      return 'error';
    default:
      return 'unknown';
  }
}

function boundedPreview(value: string | null): string | null {
  if (value === null || value.length <= TOOL_PREVIEW_MAX_CHARS) return value;
  return `${value.slice(0, TOOL_PREVIEW_MAX_CHARS)}…`;
}

function projectWorkItem(row: FindingWorkItemRow | null): FindingWorkItemToolSummary | null {
  if (!row) return null;
  return {
    provider: row.provider,
    externalKey: row.externalKey,
    url: row.url,
    status: row.status,
    syncStatus: row.syncStatus,
    lastError: row.lastError,
  };
}

function projectHandoff(row: FindingHandoffRow | null): FindingHandoffToolSummary | null {
  if (!row) return null;
  return {
    provider: row.provider,
    status: row.status,
    workItemId: row.workItemId,
    lastError: row.lastError,
  };
}

function occurrenceDetectionCount(occurrence: FindingOccurrenceRow): number {
  return occurrence.trimmedDetectionCount + occurrence.detectionTimestamps.length;
}

function occurrenceLastDetectedAt(occurrence: FindingOccurrenceRow): number | null {
  return occurrence.detectionTimestamps.at(-1) ?? null;
}

function boundStrings(value: unknown, maxChars: number): { value: unknown; truncated: boolean } {
  let truncated = false;

  function walk(input: unknown): unknown {
    if (typeof input === 'string') {
      if (input.length <= maxChars) return input;
      truncated = true;
      return `${input.slice(0, maxChars)}…[truncated ${input.length - maxChars} chars]`;
    }
    if (Array.isArray(input)) return input.map(walk);
    if (input && typeof input === 'object') {
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>).map(([key, entry]) => [key, walk(entry)]),
      );
    }
    return input;
  }

  return { value: walk(value), truncated };
}
