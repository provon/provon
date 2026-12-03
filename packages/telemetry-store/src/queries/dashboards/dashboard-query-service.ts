import type {
  DashboardQueryWidgetDefinition,
  DashboardQueryExecutionOptions,
  DashboardQueryExecutionResult,
  DashboardWidgetQueryExecution,
  DashboardQueryService,
} from '@provon/observability/dashboards/query-service';
import {
  chooseDashboardTimeBucket,
  executeWidgetQueryWithPriorRange,
  type DashboardQueryTables,
} from './dashboard-query-compiler.js';
import type { TelemetryQueryExecutor } from '../../sql/query-executor.js';
import type { TelemetryTableShape } from '../../schema/read-model.js';
import { DEFAULT_SPANS_TABLE, DEFAULT_TRACE_SUMMARIES_TABLE } from '../../schema/table-names.js';
import type { TelemetrySqlDialect } from '../../sql/dialect.js';
import type { TimeBucket } from '@provon/observability/dashboards/definition';

export interface DuckDBTelemetryDashboardQueryServiceOptions {
  executor: TelemetryQueryExecutor;
  spansTable?: string;
  traceSummariesTable?: string;
  summaryTableShape?: TelemetryTableShape;
  readModel?: 'summaries' | 'append-only-spans';
  sqlDialect?: TelemetrySqlDialect;
  maxConcurrentWidgets?: number;
}

// Each widget fans out to two remote warehouse queries (current window and
// prior-window trend), which are IO-bound; a default pool of 6 keeps a
// typical multi-widget dashboard within two waves while the hard cap
// prevents one request from saturating the warehouse connection budget.
const DEFAULT_MAX_CONCURRENT_WIDGETS = 6;
const MAX_CONCURRENT_WIDGETS = 8;

interface TimeseriesBoundPlan {
  readonly startMs: number;
  readonly endMs: number;
  readonly timeBucket: TimeBucket;
}

interface UnboundedTimeseriesPlan {
  readonly empty: boolean;
  readonly widgets: ReadonlyMap<string, TimeseriesBoundPlan>;
}

export class DuckDBTelemetryDashboardQueryService implements DashboardQueryService {
  private readonly executor: TelemetryQueryExecutor;
  private readonly tables: DashboardQueryTables;
  readonly maxConcurrentWidgets: number;

  constructor(opts: DuckDBTelemetryDashboardQueryServiceOptions) {
    this.executor = opts.executor;
    this.tables = {
      ...(opts.spansTable ? { spansTable: opts.spansTable } : {}),
      ...(opts.traceSummariesTable ? { traceSummariesTable: opts.traceSummariesTable } : {}),
      ...(opts.summaryTableShape ? { summaryTableShape: opts.summaryTableShape } : {}),
      ...(opts.readModel ? { readModel: opts.readModel } : {}),
      ...(opts.sqlDialect ? { sqlDialect: opts.sqlDialect } : {}),
    };
    this.maxConcurrentWidgets = normalizeConcurrency(
      opts.maxConcurrentWidgets,
      DEFAULT_MAX_CONCURRENT_WIDGETS,
    );
  }

  async executeWidgetsWithPriorRange(
    projectId: string,
    widgets: DashboardQueryWidgetDefinition[],
    startMs: number,
    endMs: number,
    options: DashboardQueryExecutionOptions = {},
  ): Promise<DashboardQueryExecutionResult> {
    const startedAtMs = nowMs();
    const results: DashboardWidgetQueryExecution[] = [];
    const signal = options.signal;
    const maxConcurrency = normalizeConcurrency(options.maxConcurrency, this.maxConcurrentWidgets);
    const unboundedPlan = await this.prepareUnboundedTimeseriesPlan(
      projectId,
      widgets,
      startMs,
      signal,
    );
    let nextIndex = 0;

    const executeNext = async (): Promise<void> => {
      while (nextIndex < widgets.length) {
        throwIfAborted(signal);
        const index = nextIndex;
        nextIndex += 1;

        const result = await this.executeWidget(
          projectId,
          widgets[index]!,
          index,
          startMs,
          endMs,
          signal,
          unboundedPlan,
        );
        results[index] = result;
        await options.onWidgetResult?.(result);
      }
    };

    try {
      const workers = Array.from({ length: Math.min(maxConcurrency, widgets.length) }, () =>
        executeNext(),
      );
      await Promise.all(workers);
      return {
        widgets: compactResults(results),
        aborted: false,
        durationMs: elapsedMs(startedAtMs),
      };
    } catch (err) {
      if (!isAbortError(err, signal)) throw err;
      return {
        widgets: compactResults(results),
        aborted: true,
        durationMs: elapsedMs(startedAtMs),
      };
    }
  }

  private async executeWidget(
    projectId: string,
    widget: DashboardQueryWidgetDefinition,
    index: number,
    startMs: number,
    endMs: number,
    signal: AbortSignal | undefined,
    unboundedPlan: UnboundedTimeseriesPlan | null,
  ): Promise<DashboardWidgetQueryExecution> {
    const startedAtMs = nowMs();
    try {
      throwIfAborted(signal);
      if (unboundedPlan?.empty && widget.query.shape === 'timeseries') {
        return {
          status: 'success',
          index,
          widget,
          result: { rows: [], trend: null },
          durationMs: elapsedMs(startedAtMs),
        };
      }

      const override = unboundedPlan?.widgets.get(widget.id);
      const effectiveWidget = override
        ? { ...widget, query: { ...widget.query, timeBucket: override.timeBucket } }
        : widget;
      const effectiveStartMs = override?.startMs ?? startMs;
      const effectiveEndMs = override?.endMs ?? endMs;
      const result = await executeWidgetQueryWithPriorRange(
        this.executor,
        projectId,
        effectiveStartMs,
        effectiveEndMs,
        effectiveWidget,
        { signal },
        this.tables,
      );
      throwIfAborted(signal);
      return {
        status: 'success',
        index,
        widget: effectiveWidget,
        result,
        durationMs: elapsedMs(startedAtMs),
      };
    } catch (err) {
      if (isAbortError(err, signal)) throw err;
      return {
        status: 'error',
        index,
        widget,
        error: err,
        durationMs: elapsedMs(startedAtMs),
      };
    }
  }

  private async prepareUnboundedTimeseriesPlan(
    projectId: string,
    widgets: readonly DashboardQueryWidgetDefinition[],
    startMs: number,
    signal: AbortSignal | undefined,
  ): Promise<UnboundedTimeseriesPlan | null> {
    if (startMs > 0) return null;
    const timeseriesWidgets = widgets.filter((widget) => widget.query.shape === 'timeseries');
    if (timeseriesWidgets.length === 0) return null;

    let extent: { minMs: number; maxMs: number } | null;
    try {
      extent = await this.queryTimeseriesExtent(projectId, signal);
    } catch {
      // Preserve the compiler's existing explicit error for real query failures;
      // missing tables are normalized to empty rows by the host executor instead.
      return null;
    }
    if (!extent) return { empty: true, widgets: new Map() };

    const plans = new Map<string, TimeseriesBoundPlan>();
    for (const widget of timeseriesWidgets) {
      plans.set(widget.id, {
        startMs: extent.minMs,
        endMs: extent.maxMs,
        timeBucket: chooseDashboardTimeBucket(widget.query.timeBucket, extent.minMs, extent.maxMs),
      });
    }
    return { empty: false, widgets: plans };
  }

  private async queryTimeseriesExtent(
    projectId: string,
    signal: AbortSignal | undefined,
  ): Promise<{ minMs: number; maxMs: number } | null> {
    const useSpansReadModel = this.tables.readModel === 'append-only-spans';
    const table = useSpansReadModel
      ? (this.tables.spansTable ?? DEFAULT_SPANS_TABLE)
      : (this.tables.traceSummariesTable ?? DEFAULT_TRACE_SUMMARIES_TABLE);
    const timeColumn = useSpansReadModel ? 'start_ms' : 'started_at';
    const tableExpression = this.tables.sqlDialect?.identifierName(table) ?? table;

    const { rows } = await this.executor.execute<{ min_ms?: unknown; max_ms?: unknown }>(
      {
        sql: `SELECT min(${timeColumn}) AS min_ms, max(${timeColumn}) AS max_ms FROM ${tableExpression} WHERE project_id = $1`,
        params: [projectId],
      },
      { signal },
    );

    const row = rows[0];
    const minMs = Number(row?.min_ms);
    const maxMs = Number(row?.max_ms);
    if (!Number.isSafeInteger(minMs) || !Number.isSafeInteger(maxMs) || minMs <= 0 || maxMs <= 0) {
      return null;
    }
    return { minMs, maxMs };
  }
}

export function createDuckDBTelemetryDashboardQueryService(
  opts: DuckDBTelemetryDashboardQueryServiceOptions,
): DashboardQueryService {
  return new DuckDBTelemetryDashboardQueryService(opts);
}

function normalizeConcurrency(value: number | undefined, fallback: number): number {
  if (!Number.isInteger(value) || !value) return fallback;
  return Math.max(1, Math.min(value, MAX_CONCURRENT_WIDGETS));
}

function compactResults(results: DashboardWidgetQueryExecution[]): DashboardWidgetQueryExecution[] {
  return results.filter((result): result is DashboardWidgetQueryExecution => Boolean(result));
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  const error = new Error('Dashboard query aborted');
  error.name = 'AbortError';
  throw error;
}

function isAbortError(error: unknown, signal: AbortSignal | undefined): boolean {
  return Boolean(
    signal?.aborted ||
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')),
  );
}

function nowMs(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

function elapsedMs(startedAtMs: number): number {
  return Math.max(0, nowMs() - startedAtMs);
}
