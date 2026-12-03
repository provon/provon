/**
 * Neutral read model for diagnostics run history.
 *
 * Every analysis run (knowledge extraction, diagnostic rule, dataset
 * collection...) emits one `conversation_analysis_run` span; this contract
 * projects those spans into a domain-neutral run record so workbenches can
 * show run history without any analysis-domain package owning the query.
 */

export type AnalysisRunStatus = 'completed' | 'skipped' | 'failed';

export const ANALYSIS_RUN_STATUSES = ['completed', 'skipped', 'failed'] as const;

/** One analysis run over one conversation, projected from its telemetry span. */
export interface AnalysisRunRecord {
  spanId: string;
  traceId: string;
  conversationId: string | null;
  jobId: string;
  jobKind: string;
  origin: string;
  attempt: number;
  targetKind: string;
  targetIds: string[];
  status: AnalysisRunStatus;
  skipReason: string | null;
  resultCount: number;
  /**
   * Domain-specific run metrics carried by `provon.analysis.*` span
   * attributes, keyed without the prefix.
   */
  attributes: Record<string, string | number | boolean>;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  errorMessage: string | null;
}

export interface AnalysisRunStatusCounts {
  total: number;
  completed: number;
  skipped: number;
  failed: number;
}

export interface ListAnalysisRunsOptions {
  /** Analysis job kind, matched against `provon.analysis.job.kind`. */
  jobKind: string;
  jobId?: string;
  /** Restrict to runs addressing one target (goal id, rule id...). */
  targetId?: string;
  status?: AnalysisRunStatus;
  startMs?: number;
  endMs?: number;
  limit?: number;
  offset?: number;
}

export interface AnalysisRunPage {
  runs: AnalysisRunRecord[];
  counts: AnalysisRunStatusCounts;
}

export interface AnalysisRunHistory {
  listAnalysisRuns(projectId: string, options: ListAnalysisRunsOptions): Promise<AnalysisRunPage>;
}
