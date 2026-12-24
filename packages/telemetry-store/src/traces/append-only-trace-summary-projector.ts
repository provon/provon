import { guardrailHitsFromEvents } from '@provon/observability/guardrails/hits';
import { readTraceEvents } from './events.js';
import { sql, type SQL } from 'drizzle-orm';
import type { TraceSummaryMaterializationTarget } from '@provon/observability/trace-summary/materialization';
import {
  type EventDateRange,
  duckDbIdentifier,
  eventDateFromMs,
  normalizeEventDate,
  nullableNumber,
  nullableString,
  stringArray,
} from '../duckdb/sql.js';
import { compileSqlObject, type TelemetryQueryExecutor } from '../sql/query-executor.js';
import {
  DEDUPED_SPANS_TABLE,
  DEDUPED_TRACE_SUMMARIES_TABLE,
  appendOnlyTelemetryCtes,
  dedupedSpansCte,
  dedupedTraceSummariesCte,
  telemetryReadTable,
  telemetryWithClause,
  type TelemetryTableShape,
} from '../schema/read-model.js';
import { DEFAULT_SPANS_TABLE, DEFAULT_TRACE_SUMMARIES_TABLE } from '../schema/table-names.js';
import {
  type TelemetrySummaryStatus,
  type TraceSummaryWritableRow,
} from '../summaries/writable-rows.js';
import {
  nonEmptyUnique,
  traceSummaryEventDateExpression,
  traceSummaryProjection,
} from './trace-summary-projection.js';

export interface TraceSummaryProjectorOptions {
  executor: TelemetryQueryExecutor;
  spansTable?: string;
  traceSummariesTable?: string;
  tableShape?: TelemetryTableShape;
}

export class TraceSummaryProjector {
  private readonly executor: TelemetryQueryExecutor;
  private readonly spansTable: SQL;
  private readonly traceSummariesTable: SQL;
  private readonly tableShape: TelemetryTableShape;

  constructor(opts: TraceSummaryProjectorOptions) {
    this.executor = opts.executor;
    this.spansTable = duckDbIdentifier(opts.spansTable ?? DEFAULT_SPANS_TABLE);
    this.traceSummariesTable = duckDbIdentifier(
      opts.traceSummariesTable ?? DEFAULT_TRACE_SUMMARIES_TABLE,
    );
    this.tableShape = opts.tableShape ?? 'unique-key';
  }

  async projectTraceSummaries(
    projectId: string,
    targets: readonly TraceSummaryMaterializationTarget[],
  ): Promise<TraceSummaryWritableRow[]> {
    const { traceIds, eventDates } = materializationTargetProjectionScope(targets);
    if (traceIds.length === 0) return [];
    const eventDateRange = await this.resolveTraceEventDateRange(projectId, traceIds, eventDates);
    return this.projectTraceSummaryRows(projectId, traceIds, eventDateRange);
  }

  async projectTraceSummaryRows(
    projectId: string,
    traceIds: readonly string[],
    eventDateRange?: EventDateRange,
  ): Promise<TraceSummaryWritableRow[]> {
    const normalizedTraceIds = nonEmptyUnique(traceIds);
    if (normalizedTraceIds.length === 0) return [];

    const { sourceTable, ctes } = this.traceProjectionSource(
      projectId,
      normalizedTraceIds,
      eventDateRange,
    );
    const { rows } = await this.exec<Record<string, unknown>>(sql`
      ${ctes}
      ${traceSummaryProjection({
        sourceTable,
        projectId,
        ...(this.tableShape === 'unique-key'
          ? { traceFilter: traceIdInFilter(normalizedTraceIds) }
          : {}),
        eventDate: traceSummaryEventDateExpression(),
        arrayAggregate: 'array_agg',
      })}
      ORDER BY trace_id ASC
    `);
    return rows.map(traceSummaryWritableRowFromProjectionRow);
  }

  private exec<T = Record<string, unknown>>(query: SQL): Promise<{ rows: T[] }> {
    return this.executor.execute<T>(compileSqlObject(query));
  }

  private traceProjectionSource(
    projectId: string,
    traceIds: readonly string[],
    eventDateRange?: EventDateRange,
  ): { sourceTable: SQL; ctes: SQL } {
    const sourceTable = telemetryReadTable(this.tableShape, this.spansTable, DEDUPED_SPANS_TABLE);
    return {
      sourceTable,
      ctes: telemetryWithClause(
        appendOnlyTelemetryCtes(this.tableShape, [
          dedupedSpansCte({
            table: this.spansTable,
            projectId,
            traceIds,
            ...(eventDateRange ? { eventDateRange } : {}),
          }),
        ]),
      ),
    };
  }

  private async resolveTraceEventDateRange(
    projectId: string,
    traceIds: readonly string[],
    eventDates: readonly string[],
  ): Promise<EventDateRange | undefined> {
    if (this.tableShape !== 'append-only') return undefined;
    const dates = new Set(eventDates);
    const sourceTable = telemetryReadTable(
      this.tableShape,
      this.traceSummariesTable,
      DEDUPED_TRACE_SUMMARIES_TABLE,
    );
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedTraceSummariesCte({ table: this.traceSummariesTable, projectId, traceIds }),
      ]),
    );
    const { rows } = await this.exec<Record<string, unknown>>(sql`
      ${ctes}
      SELECT started_at, finished_at
      FROM ${sourceTable}
      WHERE project_id = ${projectId}
        AND trace_id IN (${sql.join(
          traceIds.map((traceId) => sql`${traceId}`),
          sql`, `,
        )})
    `);
    for (const row of rows) {
      const startedAt = nullableNumber(row['started_at']);
      const finishedAt = nullableNumber(row['finished_at']);
      if (startedAt !== null) dates.add(eventDateFromMs(startedAt));
      if (finishedAt !== null) dates.add(eventDateFromMs(finishedAt));
    }
    const orderedDates = [...dates].sort();
    const startDate = normalizeEventDate(orderedDates[0]);
    const endDate = normalizeEventDate(orderedDates.at(-1));
    return startDate || endDate
      ? {
          ...(startDate ? { startDate } : {}),
          ...(endDate ? { endDate } : {}),
        }
      : undefined;
  }
}

export function createTraceSummaryProjector(
  opts: TraceSummaryProjectorOptions,
): TraceSummaryProjector {
  return new TraceSummaryProjector(opts);
}

export function traceSummaryWritableRowFromProjectionRow(
  row: Record<string, unknown>,
): TraceSummaryWritableRow {
  const startedAt = requiredNumber(row['started_at'], 'started_at');
  const finishedAt = nullableNumber(row['finished_at']);
  const firstIngestedAt = requiredNumber(row['first_ingested_at'], 'first_ingested_at');
  const lastIngestedAt = requiredNumber(row['last_ingested_at'], 'last_ingested_at');
  return {
    project_id: requiredString(row['project_id'], 'project_id'),
    event_date: eventDateFromMs(startedAt),
    trace_id: requiredString(row['trace_id'], 'trace_id'),
    root_span_id: nullableString(row['root_span_id']),
    root_span_name: requiredString(row['root_span_name'], 'root_span_name'),
    root_span_started_at: nullableNumber(row['root_span_started_at']),
    started_at: startedAt,
    finished_at: finishedAt,
    duration_ms: nullableNumber(row['duration_ms']),
    span_count: requiredNumber(row['span_count'], 'span_count'),
    error_span_count: requiredNumber(row['error_span_count'], 'error_span_count'),
    status: summaryStatus(row['status']),
    user_id: nullableString(row['user_id']),
    user_hash: nullableString(row['user_hash']),
    conversation_id: nullableString(row['conversation_id']),
    environments: nullableStringArray(row['environments']),
    types: nullableStringArray(row['types']),
    models: nullableStringArray(row['models']),
    providers: nullableStringArray(row['providers']),
    agents: nullableStringArray(row['agents']),
    workflows: nullableStringArray(row['workflows']),
    tools: nullableStringArray(row['tools']),
    guardrail_hits: JSON.stringify(
      guardrailHitsFromEvents(readTraceEvents(row['span_events'], row['span_count'])),
    ),
    input_tokens: requiredNumber(row['input_tokens'], 'input_tokens'),
    output_tokens: requiredNumber(row['output_tokens'], 'output_tokens'),
    reasoning_output_tokens: requiredNumber(
      row['reasoning_output_tokens'],
      'reasoning_output_tokens',
    ),
    cache_creation_input_tokens: requiredNumber(
      row['cache_creation_input_tokens'],
      'cache_creation_input_tokens',
    ),
    cache_read_input_tokens: requiredNumber(
      row['cache_read_input_tokens'],
      'cache_read_input_tokens',
    ),
    tool_span_count: requiredNumber(row['tool_span_count'], 'tool_span_count'),
    total_cost_usd: requiredNumber(row['total_cost_usd'], 'total_cost_usd'),
    input_preview: nullableString(row['input_preview']),
    output_preview: nullableString(row['output_preview']),
    first_ingested_at: firstIngestedAt,
    last_ingested_at: lastIngestedAt,
    updated_at: nullableNumber(row['updated_at']) ?? lastIngestedAt,
  };
}

function traceIdInFilter(traceIds: readonly string[]): SQL {
  const normalized = nonEmptyUnique(traceIds);
  if (normalized.length === 0) return sql``;
  return sql`AND trace_id IN (${sql.join(
    normalized.map((traceId) => sql`${traceId}`),
    sql`, `,
  )})`;
}

function materializationTargetProjectionScope(
  targets: readonly TraceSummaryMaterializationTarget[],
): { traceIds: string[]; eventDates: string[] } {
  const traceIds = nonEmptyUnique(targets.map((target) => target.traceId));
  const eventDates = nonEmptyUnique(
    targets.flatMap((target) => (target.eventDate ? [target.eventDate] : [])),
  );
  return { traceIds, eventDates };
}

function requiredString(value: unknown, key: string): string {
  const normalized = nullableString(value);
  if (normalized === null) throw new Error(`Trace summary projection row is missing ${key}`);
  return normalized;
}

function requiredNumber(value: unknown, key: string): number {
  const normalized = nullableNumber(value);
  if (normalized === null) throw new Error(`Trace summary projection row is missing ${key}`);
  return normalized;
}

function nullableStringArray(value: unknown): readonly string[] | null {
  const normalized = stringArray(value);
  return normalized.length > 0 ? normalized : null;
}

function summaryStatus(value: unknown): TelemetrySummaryStatus {
  return value === 'OK' || value === 'ERROR' || value === 'UNSET' ? value : 'UNSET';
}
