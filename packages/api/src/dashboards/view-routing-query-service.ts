import type {
  DashboardQueryExecutionOptions,
  DashboardQueryExecutionResult,
  DashboardQueryService,
  DashboardQueryWidgetDefinition,
  DashboardWidgetQueryExecution,
} from '@provon/observability/dashboards/query-service';

/**
 * Routes a mixed widget batch by `query.view` to the service that owns that
 * view. The spans service handles the telemetry widgets; the findings service
 * handles its own view. Widget indices are preserved when results are merged,
 * and `onWidgetResult` callbacks are forwarded so the SSE stream emits each
 * widget as soon as its owning service resolves it.
 *
 * A widget whose view has no registered service fails explicitly rather than
 * being silently dropped.
 */
export class ViewRoutingDashboardQueryService implements DashboardQueryService {
  readonly maxConcurrentWidgets: number;

  private readonly routes: Partial<Record<string, DashboardQueryService>>;

  constructor(input: { spans: DashboardQueryService; findings?: DashboardQueryService }) {
    this.routes = {
      spans: input.spans,
      ...(input.findings ? { findings: input.findings } : {}),
    };
    this.maxConcurrentWidgets = input.spans.maxConcurrentWidgets ?? 3;
  }

  async executeWidgetsWithPriorRange(
    projectId: string,
    widgets: DashboardQueryWidgetDefinition[],
    startMs: number,
    endMs: number,
    options: DashboardQueryExecutionOptions = {},
  ): Promise<DashboardQueryExecutionResult> {
    const startedAtMs = nowMs();
    const buckets = new Map<
      string,
      { widget: DashboardQueryWidgetDefinition; originalIndex: number }[]
    >();
    for (let originalIndex = 0; originalIndex < widgets.length; originalIndex += 1) {
      const widget = widgets[originalIndex]!;
      const view = widget.query.view;
      const bucket = buckets.get(view) ?? [];
      bucket.push({ widget, originalIndex });
      buckets.set(view, bucket);
    }

    const merged: (DashboardWidgetQueryExecution | undefined)[] = new Array(widgets.length);

    const forward = (execution: DashboardWidgetQueryExecution): void => {
      merged[execution.index] = execution;
      void options.onWidgetResult?.(execution);
    };

    const tasks: Promise<void>[] = [];
    for (const [view, bucket] of buckets.entries()) {
      const service = this.routes[view];
      if (!service) {
        for (const { widget, originalIndex } of bucket) {
          const execution: DashboardWidgetQueryExecution = {
            status: 'error',
            index: originalIndex,
            widget,
            error: new Error(`No dashboard query service registered for view: ${view}`),
            durationMs: 0,
          };
          forward(execution);
        }
        continue;
      }
      const subWidgets = bucket.map((entry) => entry.widget);
      const task = service
        .executeWidgetsWithPriorRange(projectId, subWidgets, startMs, endMs, {
          signal: options.signal,
          maxConcurrency: options.maxConcurrency,
          onWidgetResult: (subExecution) => {
            const originalIndex = bucket[subExecution.index]?.originalIndex ?? subExecution.index;
            forward({ ...subExecution, index: originalIndex });
          },
        })
        .then((result) => {
          for (const execution of result.widgets) {
            const originalIndex = bucket[execution.index]?.originalIndex ?? execution.index;
            if (!merged[originalIndex]) {
              forward({ ...execution, index: originalIndex });
            }
          }
        });
      tasks.push(task);
    }

    await Promise.all(tasks);

    return {
      widgets: compact(merged),
      aborted: false,
      durationMs: elapsedMs(startedAtMs),
    };
  }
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
