import type { DashboardWidgetQueryResult, QueryDefinition } from './definition.js';

/** Execution input excludes widget layout, presentation and interactive controls. */
export interface DashboardQueryWidgetDefinition {
  id: string;
  title: string;
  query: QueryDefinition;
}

export interface DashboardWidgetQuerySuccess {
  status: 'success';
  index: number;
  widget: DashboardQueryWidgetDefinition;
  result: DashboardWidgetQueryResult;
  durationMs: number;
}

export interface DashboardWidgetQueryFailure {
  status: 'error';
  index: number;
  widget: DashboardQueryWidgetDefinition;
  error: unknown;
  durationMs: number;
}

export type DashboardWidgetQueryExecution =
  | DashboardWidgetQuerySuccess
  | DashboardWidgetQueryFailure;

export interface DashboardQueryExecutionOptions {
  signal?: AbortSignal;
  maxConcurrency?: number;
  onWidgetResult?: (result: DashboardWidgetQueryExecution) => void | Promise<void>;
}

export interface DashboardQueryExecutionResult {
  widgets: DashboardWidgetQueryExecution[];
  aborted: boolean;
  durationMs: number;
}

export interface DashboardQueryService {
  /**
   * Widget queries this service runs concurrently. Lets callers report the
   * real execution capacity instead of guessing; services that cannot declare
   * it up front leave this unset and callers fall back to their own default.
   */
  readonly maxConcurrentWidgets?: number;
  executeWidgetsWithPriorRange(
    projectId: string,
    widgets: DashboardQueryWidgetDefinition[],
    startMs: number,
    endMs: number,
    options?: DashboardQueryExecutionOptions,
  ): Promise<DashboardQueryExecutionResult>;
}
