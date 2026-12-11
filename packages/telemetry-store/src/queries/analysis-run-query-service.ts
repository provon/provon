import { sql, type SQL } from 'drizzle-orm';
import type {
  AnalysisRunHistory,
  AnalysisRunPage,
  AnalysisRunRecord,
  AnalysisRunStatus,
  AnalysisRunStatusCounts,
  ListAnalysisRunsOptions,
} from '@provon/observability/analysis/run-history';
import { ANALYSIS_RUN_STATUSES } from '@provon/observability/analysis/run-history';
import { clampLimit, duckDbIdentifier, nullableNumber, nullableString } from '../duckdb/sql.js';
import { compileSqlObject, type TelemetryQueryExecutor } from '../sql/query-executor.js';
import {
  appendOnlyTelemetryCtes,
  dedupedSpansCte,
  DEDUPED_SPANS_TABLE,
  telemetryReadTable,
  telemetryWithClause,
  type TelemetryTableShape,
} from '../schema/read-model.js';
import { DEFAULT_SPANS_TABLE } from '../schema/table-names.js';
import { duckDbTelemetrySqlDialect, type TelemetrySqlDialect } from '../sql/dialect.js';
import { DIAGNOSTIC_ANALYSIS_SCOPE } from '../traces/analysis-scope.js';

const DERIVED_KIND = 'conversation_analysis_run';
const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;

/** Literal attribute keys; each SQL dialect owns nested JSON extraction syntax. */
const ATTR_KEYS = {
  derivedKind: 'provon.derived.kind',
  jobId: 'provon.analysis.job.id',
  jobKind: 'provon.analysis.job.kind',
  targetIds: 'provon.analysis.target.ids',
  status: 'provon.analysis.status',
} as const;

const ANALYSIS_ATTR_PREFIX = 'provon.analysis.';
const RESERVED_ATTR_KEYS = new Set([
  'job.id',
  'job.kind',
  'job.revision',
  'job.origin',
  'job.attempt',
  'target.kind',
  'target.id',
  'target.ids',
  'status',
  'skip_reason',
  'result_count',
  'performed',
]);

interface AnalysisRunRow {
  trace_id: string;
  span_id: string;
  conversation_id: string | null;
  start_ms: number | string;
  end_ms: number | string;
  raw_span_json: string | null;
}

interface AnalysisRunStatusRow {
  run_status: string | null;
  count: number | string | bigint;
}

export interface DuckDBAnalysisRunQueryServiceOptions {
  executor: TelemetryQueryExecutor;
  table?: string;
  tableShape?: TelemetryTableShape;
  sqlDialect?: TelemetrySqlDialect;
}

/**
 * Projects `conversation_analysis_run` spans into neutral analysis run records.
 * Run history is telemetry: the span attributes (kept in `raw_span_json`) hold
 * job kind, status and domain metrics, while `scope_name` is a hot column.
 */
export class DuckDBAnalysisRunQueryService implements AnalysisRunHistory {
  private readonly executor: TelemetryQueryExecutor;
  private readonly spansTable: SQL;
  private readonly tableShape: TelemetryTableShape;
  private readonly dialect: TelemetrySqlDialect;

  constructor(opts: DuckDBAnalysisRunQueryServiceOptions) {
    this.executor = opts.executor;
    this.spansTable = duckDbIdentifier(opts.table ?? DEFAULT_SPANS_TABLE);
    this.tableShape = opts.tableShape ?? 'unique-key';
    this.dialect = opts.sqlDialect ?? duckDbTelemetrySqlDialect;
  }

  private exec<T = Record<string, unknown>>(query: SQL): Promise<{ rows: T[] }> {
    return this.executor.execute<T>(compileSqlObject(query));
  }

  private jsonText(alias: string, key: string): SQL {
    const column = alias ? `${alias}.raw_span_json` : 'raw_span_json';
    return sql.raw(this.dialect.jsonTextExpression(column, ['attributes', key]));
  }

  async listAnalysisRuns(
    projectId: string,
    options: ListAnalysisRunsOptions,
  ): Promise<AnalysisRunPage> {
    if (this.dialect.name === 'basin-sql') return this.listBasinAnalysisRuns(projectId, options);
    const limit = Math.max(
      1,
      Math.min(clampLimit(options.limit ?? DEFAULT_PAGE_LIMIT), MAX_PAGE_LIMIT),
    );
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const sourceTable = telemetryReadTable(this.tableShape, this.spansTable, DEDUPED_SPANS_TABLE);
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedSpansCte({ table: this.spansTable, projectId }),
      ]),
    );
    const filters = this.filterConditions('s', options, projectId);

    const listQuery = sql`
      ${ctes}
      SELECT s.trace_id, s.span_id, s.conversation_id, s.start_ms, s.end_ms, s.raw_span_json
      FROM ${sourceTable} AS s
      WHERE ${sql.join(filters, sql` AND `)}
      ORDER BY s.start_ms DESC, s.span_id DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
    const countQuery = sql`
      ${ctes}
      SELECT ${this.jsonText('s', ATTR_KEYS.status)} AS run_status, count(*) AS count
      FROM ${sourceTable} AS s
      WHERE ${sql.join(
        this.filterConditions('s', { ...options, status: undefined }, projectId),
        sql` AND `,
      )}
      GROUP BY run_status
    `;
    const [runRows, statusRows] = await Promise.all([
      this.exec<AnalysisRunRow>(listQuery),
      this.exec<AnalysisRunStatusRow>(countQuery),
    ]);
    return {
      runs: runRows.rows.map(runFromRow),
      counts: countsFromRows(statusRows.rows),
    };
  }

  private async listBasinAnalysisRuns(
    projectId: string,
    options: ListAnalysisRunsOptions,
  ): Promise<AnalysisRunPage> {
    // R2 JSON scalar functions reject payloads above 2 KB. Scan only diagnostic
    // spans in bounded pages and interpret full attributes here, without truncating
    // evidence, changing persistence, or relying on SQL predicate evaluation order.
    const limit = Math.max(
      1,
      Math.min(clampLimit(options.limit ?? DEFAULT_PAGE_LIMIT), MAX_PAGE_LIMIT),
    );
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const counts: AnalysisRunStatusCounts = { total: 0, completed: 0, skipped: 0, failed: 0 };
    const runs: AnalysisRunRecord[] = [];
    let matched = 0;
    let cursor: { startMs: number; spanId: string } | undefined;
    const source = telemetryReadTable(this.tableShape, this.spansTable, DEDUPED_SPANS_TABLE);
    const ctes = telemetryWithClause(
      appendOnlyTelemetryCtes(this.tableShape, [
        dedupedSpansCte({ table: this.spansTable, projectId }),
      ]),
    );
    while (true) {
      const filters = [
        sql`s.project_id = ${projectId}`,
        sql`s.scope_name = ${DIAGNOSTIC_ANALYSIS_SCOPE}`,
      ];
      if (Number.isFinite(options.startMs)) filters.push(sql`s.start_ms >= ${options.startMs}`);
      if (Number.isFinite(options.endMs)) filters.push(sql`s.start_ms <= ${options.endMs}`);
      if (cursor)
        filters.push(
          sql`(s.start_ms < ${cursor.startMs} OR (s.start_ms = ${cursor.startMs} AND s.span_id < ${cursor.spanId}))`,
        );
      const page = await this.exec<AnalysisRunRow>(sql`
        ${ctes}
        SELECT s.trace_id, s.span_id, s.conversation_id, s.start_ms, s.end_ms, s.raw_span_json
        FROM ${source} AS s WHERE ${sql.join(filters, sql` AND `)}
        ORDER BY s.start_ms DESC, s.span_id DESC LIMIT ${MAX_PAGE_LIMIT}
      `);
      for (const row of page.rows) {
        const attrs = parseRawSpan(row.raw_span_json).attributes ?? {};
        if (
          attrs[ATTR_KEYS.derivedKind] !== DERIVED_KIND ||
          attrs[ATTR_KEYS.jobKind] !== options.jobKind
        )
          continue;
        const run = runFromRow(row);
        if (options.jobId && run.jobId !== options.jobId) continue;
        if (options.targetId && !run.targetIds.includes(options.targetId)) continue;
        counts.total++;
        counts[run.status]++;
        if (options.status && run.status !== options.status) continue;
        if (matched++ >= offset && runs.length < limit) runs.push(run);
      }
      if (page.rows.length < MAX_PAGE_LIMIT) break;
      const last = page.rows[page.rows.length - 1]!;
      cursor = { startMs: Number(last.start_ms), spanId: last.span_id };
    }
    return { runs, counts };
  }

  private filterConditions(
    alias: string,
    options: ListAnalysisRunsOptions,
    projectId?: string,
  ): SQL[] {
    const filters: SQL[] = [];
    if (projectId) filters.push(sql`${sql.raw(alias)}.project_id = ${projectId}`);
    filters.push(
      sql`${sql.raw(alias)}.scope_name = ${DIAGNOSTIC_ANALYSIS_SCOPE}`,
      sql`${this.jsonText(alias, ATTR_KEYS.derivedKind)} = ${DERIVED_KIND}`,
      sql`${this.jsonText(alias, ATTR_KEYS.jobKind)} = ${options.jobKind}`,
    );
    if (options.jobId)
      filters.push(sql`${this.jsonText(alias, ATTR_KEYS.jobId)} = ${options.jobId}`);
    if (options.status) {
      filters.push(sql`${this.jsonText(alias, ATTR_KEYS.status)} = ${options.status}`);
    }
    if (options.targetId) {
      filters.push(
        sql`${this.jsonText(alias, ATTR_KEYS.targetIds)} LIKE ${`%"${options.targetId}"%`}`,
      );
    }
    if (Number.isFinite(options.startMs)) {
      filters.push(sql`${sql.raw(alias)}.start_ms >= ${options.startMs}`);
    }
    if (Number.isFinite(options.endMs)) {
      filters.push(sql`${sql.raw(alias)}.start_ms <= ${options.endMs}`);
    }
    return filters;
  }
}

export function createDuckDBAnalysisRunQueryService(
  opts: DuckDBAnalysisRunQueryServiceOptions,
): AnalysisRunHistory {
  return new DuckDBAnalysisRunQueryService(opts);
}

function runFromRow(row: AnalysisRunRow): AnalysisRunRecord {
  const span = parseRawSpan(row.raw_span_json);
  const attrs = span.attributes ?? {};
  const startedAt = nullableNumber(row.start_ms) ?? 0;
  const finishedAt = nullableNumber(row.end_ms) ?? startedAt;
  const status = normalizeStatus(stringAttr(attrs, 'provon.analysis.status'));
  return {
    spanId: row.span_id,
    traceId: row.trace_id,
    conversationId: nullableString(row.conversation_id),
    jobId: stringAttr(attrs, 'provon.analysis.job.id'),
    jobKind: stringAttr(attrs, 'provon.analysis.job.kind'),
    origin: stringAttr(attrs, 'provon.analysis.job.origin') || 'automatic',
    attempt: nullableNumber(attrs['provon.analysis.job.attempt']) || 1,
    targetKind: stringAttr(attrs, 'provon.analysis.target.kind'),
    targetIds: stringArrayAttr(attrs['provon.analysis.target.ids']),
    status,
    skipReason: nullableString(attrs['provon.analysis.skip_reason']),
    resultCount: nullableNumber(attrs['provon.analysis.result_count']) ?? 0,
    attributes: domainAttributes(attrs),
    startedAt,
    finishedAt,
    durationMs: Math.max(0, finishedAt - startedAt),
    errorMessage: nullableString(attrs['exception.message']),
  };
}

function countsFromRows(rows: AnalysisRunStatusRow[]): AnalysisRunStatusCounts {
  const counts: AnalysisRunStatusCounts = { total: 0, completed: 0, skipped: 0, failed: 0 };
  for (const row of rows) {
    const count = Number(row.count ?? 0);
    counts.total += count;
    const status = normalizeStatus(row.run_status);
    counts[status] += count;
  }
  return counts;
}

function normalizeStatus(value: string | null | undefined): AnalysisRunStatus {
  return ANALYSIS_RUN_STATUSES.includes(value as AnalysisRunStatus)
    ? (value as AnalysisRunStatus)
    : 'failed';
}

function domainAttributes(
  attrs: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (!key.startsWith(ANALYSIS_ATTR_PREFIX)) continue;
    const shortKey = key.slice(ANALYSIS_ATTR_PREFIX.length);
    if (RESERVED_ATTR_KEYS.has(shortKey)) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      result[shortKey] = value;
    }
  }
  return result;
}

function parseRawSpan(raw: string | null): {
  attributes?: Record<string, unknown>;
} {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as { attributes?: Record<string, unknown> };
  } catch {
    return {};
  }
}

function stringAttr(attrs: Record<string, unknown>, key: string): string {
  const value = attrs[key];
  return typeof value === 'string' ? value : '';
}

function stringArrayAttr(value: unknown): string[] {
  if (Array.isArray(value))
    return value.filter((entry): entry is string => typeof entry === 'string');
  return [];
}
