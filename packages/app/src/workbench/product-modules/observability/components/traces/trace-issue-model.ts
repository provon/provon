import type { TraceStats } from '@provon/observability/trace-summary/read-model';

export type TraceIssueId = 'all' | 'errors' | 'guardrails';

const ISSUES = [
  { id: 'all', shortLabel: 'All' },
  { id: 'errors', shortLabel: 'Errors' },
  { id: 'guardrails', shortLabel: 'Guardrails' },
] as const;

/** Counts describe the full query window, never the current issue view or page. */
export function traceIssueSummaries(stats: TraceStats | null): {
  id: TraceIssueId;
  shortLabel: string;
  count?: number;
}[] {
  return ISSUES.map((issue) => ({
    ...issue,
    ...(stats ? { count: stats.issue_counts[issue.id] } : {}),
  }));
}

export function traceIssueLabel(issueId: TraceIssueId): string {
  return ISSUES.find((issue) => issue.id === issueId)?.shortLabel ?? 'All';
}

export function normalizeTraceIssueId(value: string | null | undefined): TraceIssueId {
  return ISSUES.some((issue) => issue.id === value) ? (value as TraceIssueId) : 'all';
}
