import { traceSummaryWritableRowFromProjectionRow } from './append-only-trace-summary-projector.js';
import { TRACE_SUMMARY_WRITABLE_COLUMNS } from '../summaries/writable-rows.js';
import { sql, type SQL } from 'drizzle-orm';
import { duckDbIdentifier } from '../duckdb/sql.js';
import {
  compileSqlObject,
  executeRequiredTelemetryTransaction,
  type TelemetryQueryExecutor,
  type TelemetryTransactionExecutor,
} from '../sql/query-executor.js';
import { DEFAULT_SPANS_TABLE, DEFAULT_TRACE_SUMMARIES_TABLE } from '../schema/table-names.js';
import {
  nonEmptyUnique,
  textValuesCte,
  traceSummaryEventDateExpression,
  traceSummaryProjection,
} from './trace-summary-projection.js';

export interface DuckDBTraceSummaryMaterializerOptions {
  executor: TelemetryQueryExecutor;
  spansTable?: string;
  traceSummariesTable?: string;
}

const TRACE_IDS_CTE = 'target_trace_ids';

export class DuckDBTraceSummaryMaterializer {
  private readonly executor: TelemetryQueryExecutor;
  private readonly spansTable: SQL;
  private readonly traceSummariesTable: SQL;
  private readonly traceSummariesTableName: string;

  constructor(opts: DuckDBTraceSummaryMaterializerOptions) {
    this.executor = opts.executor;
    this.spansTable = duckDbIdentifier(opts.spansTable ?? DEFAULT_SPANS_TABLE);
    this.traceSummariesTableName = opts.traceSummariesTable ?? DEFAULT_TRACE_SUMMARIES_TABLE;
    this.traceSummariesTable = duckDbIdentifier(this.traceSummariesTableName);
  }

  async materializeSummariesForTraceIds(
    projectId: string,
    traceIds: readonly string[],
  ): Promise<void> {
    const normalized = nonEmptyUnique(traceIds);
    if (normalized.length === 0) return;

    await executeRequiredTelemetryTransaction(
      this.executor,
      'materializeTraceSummaries',
      async (executor) =>
        this.materializeSummariesForTraceIdsInTransaction(executor, projectId, normalized),
    );
  }

  async clear(projectId: string): Promise<void> {
    await executeRequiredTelemetryTransaction(this.executor, 'clearTraceSummaries', (executor) =>
      this.clearInTransaction(executor, projectId),
    );
  }

  async materializeSummariesForTraceIdsInTransaction(
    executor: TelemetryTransactionExecutor,
    projectId: string,
    traceIds: readonly string[],
  ): Promise<void> {
    const normalized = nonEmptyUnique(traceIds);
    if (normalized.length === 0) return;
    await executor.execute(
      compileSqlObject(sql`
      WITH ${textValuesCte(TRACE_IDS_CTE, 'trace_id', normalized)}
      DELETE FROM ${this.traceSummariesTable}
      WHERE project_id = ${projectId}
        AND trace_id IN (${cteValueSelect(TRACE_IDS_CTE, 'trace_id')})
    `),
    );
    const { rows } = await executor.execute<Record<string, unknown>>(
      compileSqlObject(sql`
      WITH ${textValuesCte(TRACE_IDS_CTE, 'trace_id', normalized)}
      ${traceSummaryProjection({
        sourceTable: this.spansTable,
        projectId,
        traceFilter: traceIdInFilter(normalized),
        eventDate: traceSummaryEventDateExpression(),
        arrayAggregate: 'list',
      })}
    `),
    );
    const summaries = rows.map(traceSummaryWritableRowFromProjectionRow);
    // Array values use bound scalar elements, not driver-specific ANY/list bindings.
    for (let offset = 0; offset < summaries.length; offset += 1000) {
      const values = summaries.slice(offset, offset + 1000).map(
        (row) =>
          sql`(${sql.join(
            TRACE_SUMMARY_WRITABLE_COLUMNS.map((column) => {
              const value = row[column];
              return Array.isArray(value)
                ? sql`[${sql.join(
                    value.map((entry) => sql`${entry}`),
                    sql`, `,
                  )}]`
                : sql`${value}`;
            }),
            sql`, `,
          )})`,
      );
      await executor.execute(
        compileSqlObject(sql`INSERT OR REPLACE INTO ${this.traceSummariesTable}
        (${sql.join(TRACE_SUMMARY_WRITABLE_COLUMNS.map(duckDbIdentifier), sql`, `)})
        VALUES ${sql.join(values, sql`, `)}`),
      );
    }
  }

  async clearInTransaction(
    executor: TelemetryTransactionExecutor,
    projectId: string,
  ): Promise<void> {
    await executor.execute(
      compileSqlObject(
        sql`DELETE FROM ${this.traceSummariesTable} WHERE project_id = ${projectId}`,
      ),
    );
  }
}

function cteValueSelect(name: string, column: string): SQL {
  return sql`SELECT ${duckDbIdentifier(`${name}.${column}`)} FROM ${duckDbIdentifier(name)}`;
}

function traceIdInFilter(traceIds: readonly string[]): SQL {
  const normalized = nonEmptyUnique(traceIds);
  return sql`AND trace_id IN (${sql.join(
    normalized.map((traceId) => sql`${traceId}`),
    sql`, `,
  )})`;
}
