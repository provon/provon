import type {
  DashboardQueryExecutionOptions,
  DashboardQueryExecutionResult,
  DashboardQueryWidgetDefinition,
  DashboardWidgetQueryExecution,
} from '@provon/observability/dashboards/query-service';

/**
 * Per-widget context handed to the caller's row-producing function. The
 * `startMs` / `endMs` / `signal` fields are the query-window context that
 * services comparing against the prior time window need; services that only
 * translate a store call can ignore them.
 */
export interface SequentialDashboardWidgetContext {
  projectId: string;
  startMs: number;
  endMs: number;
  signal: AbortSignal | undefined;
  widget: DashboardQueryWidgetDefinition;
  index: number;
}

export type SequentialDashboardWidgetRunner = (
  context: SequentialDashboardWidgetContext,
) => Promise<Record<string, unknown>[]>;

/**
 * Runs a batch of dashboard widgets one at a time, wrapping each one into a
 * `DashboardWidgetQueryExecution`: timing, success/error capture, abort
 * rethrow, and per-widget `onWidgetResult` forwarding (so the SSE stream
 * emits each widget as soon as it resolves). Services that own a single
 * `query.view` plug their row-producing function here instead of re-implementing
 * the loop.
 */
export async function executeDashboardWidgetsSequentially(
  projectId: string,
  widgets: DashboardQueryWidgetDefinition[],
  startMs: number,
  endMs: number,
  runWidget: SequentialDashboardWidgetRunner,
  options: DashboardQueryExecutionOptions = {},
): Promise<DashboardQueryExecutionResult> {
  const startedAtMs = nowMs();
  const executions: (DashboardWidgetQueryExecution | undefined)[] = new Array(widgets.length);

  for (let index = 0; index < widgets.length; index += 1) {
    throwIfAborted(options.signal);
    const widget = widgets[index]!;
    const startedAtWidget = nowMs();
    try {
      const rows = await runWidget({
        projectId,
        startMs,
        endMs,
        signal: options.signal,
        widget,
        index,
      });
      const execution: DashboardWidgetQueryExecution = {
        status: 'success',
        index,
        widget,
        result: { rows, trend: null },
        durationMs: elapsedMs(startedAtWidget),
      };
      executions[index] = execution;
      await options.onWidgetResult?.(execution);
    } catch (err) {
      if (isAbortError(err, options.signal)) throw err;
      const execution: DashboardWidgetQueryExecution = {
        status: 'error',
        index,
        widget,
        error: err,
        durationMs: elapsedMs(startedAtWidget),
      };
      executions[index] = execution;
      await options.onWidgetResult?.(execution);
    }
  }

  return {
    widgets: compact(executions),
    aborted: false,
    durationMs: elapsedMs(startedAtMs),
  };
}

function compact(
  rows: (DashboardWidgetQueryExecution | undefined)[],
): DashboardWidgetQueryExecution[] {
  return rows.filter((row): row is DashboardWidgetQueryExecution => Boolean(row));
}

function nowMs(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

function elapsedMs(startedAtMs: number): number {
  return Math.max(0, nowMs() - startedAtMs);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  throw new Error('Dashboard query aborted');
}

function isAbortError(error: unknown, signal: AbortSignal | undefined): boolean {
  return Boolean(
    signal?.aborted ||
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')),
  );
}
