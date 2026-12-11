import { sql, type SQL } from 'drizzle-orm';
import type {
  TelemetryUsageQueryService,
  TelemetryUsageSummary,
} from '../usage/telemetry-usage.js';
import { duckDbIdentifier, nullableNumber } from '../duckdb/sql.js';
import { compileSqlObject, type TelemetryQueryExecutor } from '../sql/query-executor.js';
import {
  DEDUPED_LOGS_TABLE,
  DEDUPED_METRICS_TABLE,
  DEDUPED_SPANS_TABLE,
  dedupedLogsCte,
  dedupedMetricsCte,
  dedupedSpansCte,
  type TelemetryTableShape,
} from '../schema/read-model.js';
import {
  DEFAULT_LOGS_TABLE,
  DEFAULT_METRICS_TABLE,
  DEFAULT_SPANS_TABLE,
} from '../schema/table-names.js';
import { DIAGNOSTIC_ANALYSIS_SCOPE } from '../traces/analysis-scope.js';

export interface DuckDBTelemetryUsageQueryServiceOptions {
  executor: TelemetryQueryExecutor;
  spansTable?: string;
  logsTable?: string;
  metricsTable?: string;
  tableShape?: TelemetryTableShape;
}

interface CountRow {
  count: number | bigint | string | null;
}

export class DuckDBTelemetryUsageQueryService implements TelemetryUsageQueryService {
  private readonly spansTable: SQL;
  private readonly logsTable: SQL;
  private readonly metricsTable: SQL;
  private readonly tableShape: TelemetryTableShape;

  constructor(private readonly opts: DuckDBTelemetryUsageQueryServiceOptions) {
    this.spansTable = duckDbIdentifier(opts.spansTable ?? DEFAULT_SPANS_TABLE);
    this.logsTable = duckDbIdentifier(opts.logsTable ?? DEFAULT_LOGS_TABLE);
    this.metricsTable = duckDbIdentifier(opts.metricsTable ?? DEFAULT_METRICS_TABLE);
    this.tableShape = opts.tableShape ?? 'unique-key';
  }

  async getTelemetryUsage(input: {
    organizationId: string;
    projectIds: readonly string[];
    start: Date;
    end: Date;
  }): Promise<TelemetryUsageSummary> {
    const periodStart = input.start.getTime();
    const periodEnd = input.end.getTime();
    if (input.projectIds.length === 0) {
      return emptyUsage(periodStart, periodEnd);
    }

    const [spans, logs, metrics] = await Promise.all([
      this.count(this.countSpansQuery(input.projectIds, periodStart, periodEnd)),
      this.count(this.countLogsQuery(input.projectIds, periodStart, periodEnd)),
      this.count(this.countMetricsQuery(input.projectIds, periodStart, periodEnd)),
    ]);

    return {
      periodStart,
      periodEnd,
      spans,
      logs,
      metrics,
      dataEvents: spans + logs + metrics,
    };
  }

  private async count(query: SQL): Promise<number> {
    const { rows } = await this.opts.executor.execute<CountRow>(compileSqlObject(query));
    return nullableNumber(rows[0]?.count) ?? 0;
  }

  private countSpansQuery(
    projectIds: readonly string[],
    periodStart: number,
    periodEnd: number,
  ): SQL {
    if (this.tableShape !== 'append-only') {
      return sql`
        SELECT COUNT(*) AS count
        FROM ${this.spansTable}
        WHERE ${projectIdsCondition(projectIds)}
          AND start_ms >= ${periodStart}
          AND start_ms < ${periodEnd}
          AND scope_name IS DISTINCT FROM ${DIAGNOSTIC_ANALYSIS_SCOPE}
      `;
    }
    return sql`
      WITH ${dedupedSpansCte({
        table: this.spansTable,
        projectIds,
        timeRange: { column: 'start_ms', startMs: periodStart, endMs: periodEnd },
      })}
      SELECT COUNT(*) AS count
      FROM ${DEDUPED_SPANS_TABLE}
      WHERE scope_name IS DISTINCT FROM ${DIAGNOSTIC_ANALYSIS_SCOPE}
    `;
  }

  private countLogsQuery(
    projectIds: readonly string[],
    periodStart: number,
    periodEnd: number,
  ): SQL {
    if (this.tableShape !== 'append-only') {
      return sql`
        SELECT COUNT(*) AS count
        FROM ${this.logsTable}
        WHERE ${projectIdsCondition(projectIds)}
          AND time_ms >= ${periodStart}
          AND time_ms < ${periodEnd}
      `;
    }
    return sql`
      WITH ${dedupedLogsCte({
        table: this.logsTable,
        projectIds,
        timeRange: { column: 'time_ms', startMs: periodStart, endMs: periodEnd },
      })}
      SELECT COUNT(*) AS count
      FROM ${DEDUPED_LOGS_TABLE}
    `;
  }

  private countMetricsQuery(
    projectIds: readonly string[],
    periodStart: number,
    periodEnd: number,
  ): SQL {
    if (this.tableShape !== 'append-only') {
      return sql`
        SELECT COUNT(*) AS count
        FROM ${this.metricsTable}
        WHERE ${projectIdsCondition(projectIds)}
          AND time_ms >= ${periodStart}
          AND time_ms < ${periodEnd}
      `;
    }
    return sql`
      WITH ${dedupedMetricsCte({
        table: this.metricsTable,
        projectIds,
        timeRange: { column: 'time_ms', startMs: periodStart, endMs: periodEnd },
      })}
      SELECT COUNT(*) AS count
      FROM ${DEDUPED_METRICS_TABLE}
    `;
  }
}

export function createDuckDBTelemetryUsageQueryService(
  opts: DuckDBTelemetryUsageQueryServiceOptions,
): TelemetryUsageQueryService {
  return new DuckDBTelemetryUsageQueryService(opts);
}

function emptyUsage(periodStart: number, periodEnd: number): TelemetryUsageSummary {
  return {
    periodStart,
    periodEnd,
    spans: 0,
    logs: 0,
    metrics: 0,
    dataEvents: 0,
  };
}

function projectIdsCondition(projectIds: readonly string[]): SQL {
  return sql`project_id IN (${sql.join(
    projectIds.map((projectId) => sql`${projectId}`),
    sql`, `,
  )})`;
}
