import type { DashboardQueryWidgetDefinition } from '@provon/observability/dashboards/query-service';
import {
  compileWidgetSql,
  type DashboardQueryTables,
  type DashboardWidgetSource,
} from './dashboard-query-compiler.js';
import type {
  CompiledSqlQuery,
  TelemetryQueryExecutionOptions,
  TelemetryQueryExecutor,
} from '../../sql/query-executor.js';

/**
 * Batched widget queries for one dashboard load.
 *
 * A dashboard issues one aggregate query per widget (two for KPI widgets that
 * carry a trend). Each of those is a remote warehouse round trip whose fixed
 * cost dominates its scan, so widgets are folded into one statement per target
 * read model: every widget keeps its own compiled SQL, and the union projects
 * each branch onto a shared envelope (`unit_key`, `time_key`, `dim_*`,
 * `metric_value`) so heterogeneous widget result sets keep one row shape.
 *
 * The envelope is deliberately built from plain casts: the Basin SQL build
 * exposes only a narrow DuckDB function set and rejects the JSON helpers
 * (`to_json`, `json_serialize`, `json_group_array`) a single-column envelope
 * would otherwise use.
 *
 * Widgets served by the summary table are never unioned with widgets that fell
 * back to the span fact table. The deployment masks a missing source table to
 * empty rows for the whole statement, so one statement mixing both tables would
 * turn one missing table into empty results for widgets whose table exists.
 */

/**
 * One widget query scheduled into a batch. `key` identifies the result inside
 * the batch response; a `single`-shape widget contributes a current-window unit
 * and a prior-window unit so its trend still comes from the same round trip.
 */
export interface DashboardWidgetBatchUnit {
  readonly key: string;
  readonly widget: DashboardQueryWidgetDefinition;
  readonly startMs: number;
  readonly endMs: number;
}

interface CompiledBatchUnit {
  readonly key: string;
  readonly widget: DashboardQueryWidgetDefinition;
  readonly compiled: ReturnType<typeof compileWidgetSql>;
}

const MAX_UNITS_PER_BATCH = 16;
/**
 * A batch the backend cannot run at all must not tax every dashboard load with
 * one failed statement. After a rejection, batching stays off for a cooldown
 * and the caller's per-widget path serves the dashboard meanwhile.
 */
const BATCH_RETRY_COOLDOWN_MS = 5 * 60_000;
let batchDisabledUntilMs = 0;

/**
 * Compiles the units into one statement per target read model (chunked so a
 * single statement stays bounded). Returns no statements when there is nothing
 * to batch.
 */
export function compileWidgetBatchSql(
  projectId: string,
  units: readonly DashboardWidgetBatchUnit[],
  tables: DashboardQueryTables = {},
): CompiledSqlQuery[] {
  if (units.length === 0) return [];
  const compiledUnits = units.map((unit) => ({
    key: unit.key,
    widget: unit.widget,
    compiled: compileWidgetSql(projectId, unit.startMs, unit.endMs, unit.widget, tables),
  }));
  const statements: CompiledSqlQuery[] = [];
  for (const group of groupUnitsBySource(compiledUnits)) {
    const dimensionCount = Math.max(...group.map((unit) => widgetDimensionCount(unit.widget)));
    for (const chunk of chunkUnits(group, MAX_UNITS_PER_BATCH)) {
      statements.push(compileBatchStatement(chunk, dimensionCount));
    }
  }
  return statements;
}

function groupUnitsBySource(units: readonly CompiledBatchUnit[]): CompiledBatchUnit[][] {
  const groups = new Map<DashboardWidgetSource, CompiledBatchUnit[]>();
  for (const unit of units) {
    const group = groups.get(unit.compiled.source);
    if (group) group.push(unit);
    else groups.set(unit.compiled.source, [unit]);
  }
  return [...groups.values()];
}

function compileBatchStatement(
  units: readonly CompiledBatchUnit[],
  dimensionCount: number,
): CompiledSqlQuery {
  const params: unknown[] = [];
  const selects = units.map((unit) => {
    // Each widget compiles against its own `$1..$n` numbering, so a union has
    // to shift the branch placeholders past the params already collected.
    const sql = renumberPlaceholders(unit.compiled.sql, params.length);
    params.push(...unit.compiled.params);
    return `${envelopeSelect(unit, dimensionCount)} FROM (${sql}) AS t`;
  });
  return { sql: selects.join('\nUNION ALL\n'), params };
}

/**
 * Projects one branch onto the union envelope: a literal unit key, the time
 * bucket when the widget is a series, one column per dimension slot (padded for
 * widgets with fewer dimensions), and the metric.
 */
function envelopeSelect(unit: CompiledBatchUnit, dimensionCount: number): string {
  const columns = [`${sqlStringLiteral(unit.key)} AS unit_key`];
  columns.push(
    unit.widget.query.shape === 'timeseries'
      ? 'CAST(t.time_key AS BIGINT) AS time_key'
      : 'CAST(NULL AS BIGINT) AS time_key',
  );
  const dimensions = widgetDimensionCount(unit.widget);
  for (let index = 0; index < dimensionCount; index += 1) {
    columns.push(
      index < dimensions
        ? `CAST(t.dimension_${index}_key AS VARCHAR) AS dim_${index}`
        : `CAST(NULL AS VARCHAR) AS dim_${index}`,
    );
  }
  columns.push('CAST(t.metric_value AS DOUBLE) AS metric_value');
  return `SELECT ${columns.join(', ')}`;
}

/** Restores the column names the widget's own compiled query produced. */
function widgetRowFromEnvelope(
  row: Record<string, unknown>,
  widget: DashboardQueryWidgetDefinition,
): Record<string, unknown> {
  const restored: Record<string, unknown> = {};
  if (widget.query.shape === 'timeseries') restored['time_key'] = row['time_key'];
  const dimensions = widgetDimensionCount(widget);
  for (let index = 0; index < dimensions; index += 1) {
    restored[`dimension_${index}_key`] = row[`dim_${index}`];
  }
  restored['metric_value'] = row['metric_value'];
  return restored;
}

function widgetDimensionCount(widget: DashboardQueryWidgetDefinition): number {
  return widget.query.dimensions?.length ?? 0;
}

/**
 * Shifts `$n` placeholders by `offset`, skipping quoted literals so text that
 * happens to contain a dollar sign is left untouched.
 */
function renumberPlaceholders(sql: string, offset: number): string {
  if (offset === 0) return sql;
  let out = '';
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index]!;
    if (quote) {
      out += character;
      if (character !== quote) continue;
      if (sql[index + 1] === quote) {
        out += sql[index + 1];
        index += 1;
      } else {
        quote = null;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      out += character;
      continue;
    }
    if (character === '$') {
      let end = index + 1;
      while (end < sql.length && sql[end]! >= '0' && sql[end]! <= '9') end += 1;
      if (end > index + 1) {
        out += `$${Number(sql.slice(index + 1, end)) + offset}`;
        index = end - 1;
        continue;
      }
    }
    out += character;
  }
  return out;
}

/**
 * Executes the units in as few warehouse statements as possible and returns rows
 * in each widget's own result shape. A batch that the backend rejects propagates
 * to the caller, which still owns the per-widget path as its fallback.
 */
export async function executeWidgetBatch(
  executor: TelemetryQueryExecutor,
  projectId: string,
  units: readonly DashboardWidgetBatchUnit[],
  options: TelemetryQueryExecutionOptions = {},
  tables: DashboardQueryTables = {},
): Promise<Map<string, Record<string, unknown>[]>> {
  const rowsByUnit = new Map<string, Record<string, unknown>[]>();
  if (units.length === 0) return rowsByUnit;
  if (Date.now() < batchDisabledUntilMs) {
    throw new Error('Dashboard widget batching is cooling down after a backend rejection');
  }
  const widgetsByKey = new Map(units.map((unit) => [unit.key, unit.widget]));
  const statements = compileWidgetBatchSql(projectId, units, tables);
  let results: Record<string, unknown>[][];
  try {
    results = await Promise.all(
      statements.map(async (compiled) => {
        const { rows } = await executor.execute<Record<string, unknown>>(compiled, options);
        return rows;
      }),
    );
  } catch (err) {
    // A cancelled request is not a backend rejection: disarming batching would
    // outlive the cancelled dashboard load by minutes and slow every later one.
    if (isCancellation(err, options.signal)) throw err;
    batchDisabledUntilMs = Date.now() + BATCH_RETRY_COOLDOWN_MS;
    console.warn('[dashboard-widget-batch] batch rejected; using per-widget queries', err);
    throw err;
  }
  for (const row of results.flat()) {
    const key = typeof row['unit_key'] === 'string' ? row['unit_key'] : null;
    const widget = key ? widgetsByKey.get(key) : undefined;
    if (!key || !widget) continue;
    const bucket = rowsByUnit.get(key);
    const mapped = widgetRowFromEnvelope(row, widget);
    if (bucket) bucket.push(mapped);
    else rowsByUnit.set(key, [mapped]);
  }
  return rowsByUnit;
}

/** Cancellation or timeout, which must not disable batching for other loads. */
function isCancellation(error: unknown, signal: AbortSignal | undefined): boolean {
  return Boolean(
    signal?.aborted ||
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')),
  );
}

function chunkUnits<T>(units: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let offset = 0; offset < units.length; offset += size) {
    chunks.push(units.slice(offset, offset + size));
  }
  return chunks;
}

function sqlStringLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
