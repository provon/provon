import type {
  DashboardQueryWidgetDefinition,
  DashboardQueryExecutionOptions,
  DashboardQueryExecutionResult,
  DashboardWidgetQueryExecution,
  DashboardQueryService,
} from '@provon/observability/dashboards/query-service';
import {
  calculateWidgetTrend,
  chooseDashboardTimeBucket,
  executeWidgetQueryWithPriorRange,
  finalizeWidgetRows,
  shouldCalculatePriorRangeTrend,
  type DashboardQueryTables,
} from './dashboard-query-compiler.js';
import { executeWidgetBatch, type DashboardWidgetBatchUnit } from './dashboard-widget-batch.js';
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
export const DEFAULT_MAX_CONCURRENT_WIDGETS = 6;
const MAX_CONCURRENT_WIDGETS = 8;

interface TimeseriesBoundPlan {
  readonly startMs: number;
  readonly endMs: number;
  readonly timeBucket: TimeBucket;
}

interface UnboundedTimeseriesPlan {
  readonly emptyWidgets: ReadonlySet<string>;
  readonly widgets: ReadonlyMap<string, TimeseriesBoundPlan>;
}

/**
 * One widget resolved against the request window: its effective range (an
 * unbounded series overrides it), whether it can skip the warehouse entirely,
 * and the prior window it needs for its trend.
 */
interface PlannedWidgetEntry {
  readonly index: number;
  readonly widget: DashboardQueryWidgetDefinition;
  readonly startMs: number;
  readonly endMs: number;
  readonly skip: boolean;
  readonly priorStartMs: number | null;
  readonly priorEndMs: number | null;
}

function unitKey(index: number): string {
  return `w${index}`;
}

function priorUnitKey(index: number): string {
  return `w${index}:prior`;
}

function planWidgetEntries(
  widgets: readonly DashboardQueryWidgetDefinition[],
  startMs: number,
  endMs: number,
  unboundedPlan: UnboundedTimeseriesPlan | null,
): PlannedWidgetEntry[] {
  return widgets.map((widget, index) => {
    const override = unboundedPlan?.widgets.get(widget.id);
    const effectiveWidget = override
      ? { ...widget, query: { ...widget.query, timeBucket: override.timeBucket } }
      : widget;
    const effectiveStartMs = override?.startMs ?? startMs;
    const effectiveEndMs = override?.endMs ?? endMs;
    const skip = unboundedPlan?.emptyWidgets.has(widget.id) ?? false;
    const wantsPrior =
      !skip &&
      shouldCalculatePriorRangeTrend(effectiveWidget) &&
      effectiveStartMs > 0 &&
      effectiveEndMs > effectiveStartMs;
    return {
      index,
      widget: effectiveWidget,
      startMs: effectiveStartMs,
      endMs: effectiveEndMs,
      skip,
      priorStartMs: wantsPrior
        ? Math.max(0, effectiveStartMs - (effectiveEndMs - effectiveStartMs))
        : null,
      priorEndMs: wantsPrior ? effectiveStartMs : null,
    };
  });
}

function batchUnitsForEntries(entries: readonly PlannedWidgetEntry[]): DashboardWidgetBatchUnit[] {
  const units: DashboardWidgetBatchUnit[] = [];
  for (const entry of entries) {
    if (entry.skip) continue;
    units.push({
      key: unitKey(entry.index),
      widget: entry.widget,
      startMs: entry.startMs,
      endMs: entry.endMs,
    });
    if (entry.priorStartMs !== null) {
      units.push({
        key: priorUnitKey(entry.index),
        widget: entry.widget,
        startMs: entry.priorStartMs,
        endMs: entry.priorEndMs ?? entry.startMs,
      });
    }
  }
  return units;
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
    const signal = options.signal;
    const maxConcurrency = normalizeConcurrency(options.maxConcurrency, this.maxConcurrentWidgets);
    let unboundedPlan: UnboundedTimeseriesPlan | null;
    try {
      unboundedPlan = await this.prepareUnboundedTimeseriesPlan(
        projectId,
        widgets,
        startMs,
        signal,
      );
    } catch (err) {
      if (isAbortError(err, signal)) {
        return { widgets: [], aborted: true, durationMs: elapsedMs(startedAtMs) };
      }
      throw err;
    }
    const entries = planWidgetEntries(widgets, startMs, endMs, unboundedPlan);

    // The batch path runs outside the per-widget worker try/catch below, so
    // normalize its abort here to the same { aborted: true } contract.
    try {
      const batchResults = await this.executeWidgetsAsBatch(projectId, entries, signal, options);
      if (batchResults) {
        return { widgets: batchResults, aborted: false, durationMs: elapsedMs(startedAtMs) };
      }
    } catch (err) {
      if (isAbortError(err, signal)) {
        return { widgets: [], aborted: true, durationMs: elapsedMs(startedAtMs) };
      }
      throw err;
    }

    const results: DashboardWidgetQueryExecution[] = [];
    let nextIndex = 0;

    const executeNext = async (): Promise<void> => {
      while (nextIndex < entries.length) {
        throwIfAborted(signal);
        const index = nextIndex;
        nextIndex += 1;

        const result = await this.executeWidget(projectId, entries[index]!, signal);
        results[index] = result;
        await options.onWidgetResult?.(result);
      }
    };

    try {
      const workers = Array.from({ length: Math.min(maxConcurrency, entries.length) }, () =>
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

  /**
   * Runs every widget (and its prior window) as one warehouse statement so the
   * dashboard costs a round trip instead of one per widget. Returns null when
   * the batch is not worth it, was aborted, or the backend rejected it; the
   * caller then falls back to independent widget queries.
   */
  private async executeWidgetsAsBatch(
    projectId: string,
    entries: readonly PlannedWidgetEntry[],
    signal: AbortSignal | undefined,
    options: DashboardQueryExecutionOptions,
  ): Promise<DashboardWidgetQueryExecution[] | null> {
    const units = batchUnitsForEntries(entries);
    if (units.length < 2) return null;
    const batchStartedAtMs = nowMs();
    let rowsByUnit: Map<string, Record<string, unknown>[]>;
    try {
      rowsByUnit = await executeWidgetBatch(
        this.executor,
        projectId,
        units,
        { signal },
        this.tables,
      );
    } catch (err) {
      if (isAbortError(err, signal)) throw err;
      return null;
    }

    const results: DashboardWidgetQueryExecution[] = [];
    for (const entry of entries) {
      const rows = entry.skip
        ? []
        : finalizeWidgetRows(
            rowsByUnit.get(unitKey(entry.index)) ?? [],
            entry.widget,
            entry.startMs,
            entry.endMs,
            this.tables,
          );
      const priorRows =
        entry.priorStartMs === null || entry.skip
          ? []
          : finalizeWidgetRows(
              rowsByUnit.get(priorUnitKey(entry.index)) ?? [],
              entry.widget,
              entry.priorStartMs,
              entry.priorEndMs ?? entry.startMs,
              this.tables,
            );
      const result: DashboardWidgetQueryExecution = {
        status: 'success',
        index: entry.index,
        widget: entry.widget,
        result: {
          rows,
          trend:
            entry.priorStartMs === null
              ? null
              : calculateWidgetTrend(entry.widget, rows, priorRows),
        },
        durationMs: elapsedMs(batchStartedAtMs),
      };
      results.push(result);
      await options.onWidgetResult?.(result);
    }
    return results;
  }

  private async executeWidget(
    projectId: string,
    entry: PlannedWidgetEntry,
    signal: AbortSignal | undefined,
  ): Promise<DashboardWidgetQueryExecution> {
    const startedAtMs = nowMs();
    const { index, widget } = entry;
    try {
      throwIfAborted(signal);
      if (entry.skip) {
        return {
          status: 'success',
          index,
          widget,
          result: { rows: [], trend: null },
          durationMs: elapsedMs(startedAtMs),
        };
      }

      const result = await executeWidgetQueryWithPriorRange(
        this.executor,
        projectId,
        entry.startMs,
        entry.endMs,
        widget,
        { signal },
        this.tables,
      );
      throwIfAborted(signal);
      return {
        status: 'success',
        index,
        widget,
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

    const byTimeBasis = new Map<boolean, DashboardQueryWidgetDefinition[]>();
    for (const widget of timeseriesWidgets) {
      const useSpanTime =
        this.tables.readModel === 'append-only-spans' || widget.query.timeBasis === 'span_start';
      const group = byTimeBasis.get(useSpanTime) ?? [];
      group.push(widget);
      byTimeBasis.set(useSpanTime, group);
    }
    const plans = new Map<string, TimeseriesBoundPlan>();
    const emptyWidgets = new Set<string>();
    try {
      const groups = await Promise.all(
        [...byTimeBasis].map(async ([useSpanTime, group]) => ({
          group,
          extent: await this.queryTimeseriesExtent(projectId, useSpanTime, signal),
        })),
      );
      for (const { group, extent } of groups) {
        for (const widget of group) {
          if (!extent) {
            emptyWidgets.add(widget.id);
            continue;
          }
          plans.set(widget.id, {
            startMs: extent.minMs,
            endMs: extent.maxMs,
            timeBucket: chooseDashboardTimeBucket(
              widget.query.timeBucket,
              extent.minMs,
              extent.maxMs,
            ),
          });
        }
      }
    } catch {
      // Preserve the compiler's existing explicit error for real query failures;
      // missing tables are normalized to empty rows by the host executor instead.
      return null;
    }
    return { emptyWidgets, widgets: plans };
  }

  private async queryTimeseriesExtent(
    projectId: string,
    useSpansReadModel: boolean,
    signal: AbortSignal | undefined,
  ): Promise<{ minMs: number; maxMs: number } | null> {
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
