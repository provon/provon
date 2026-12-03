import { executeDuckDbInsertOrIgnoreInChunks } from '../duckdb/sql.js';
import {
  executeRequiredTelemetryTransaction,
  type TelemetryQueryExecutor,
} from '../sql/query-executor.js';
import { DEFAULT_USAGE_FACTS_TABLE } from '../schema/table-names.js';
import type { UsageFactAppendInput, UsageFactSink } from './usage-fact-sink.js';

export interface DuckDBUsageFactStoreOptions {
  readonly usageFactsTable?: string;
  readonly executor: TelemetryQueryExecutor;
}

export const USAGE_FACT_COLUMNS = [
  'id',
  'organization_id',
  'project_id',
  'meter',
  'metered_object_id',
  'units',
  'requested_model',
  'resolved_model',
  'input_tokens',
  'cache_read_input_tokens',
  'cache_creation_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'occurred_at',
  'recorded_at',
] as const;

/**
 * DuckDB-backed raw usage-fact sink. Rows are append-only and deduped by the
 * table primary key `(project_id, id)`, so queue replays are ignored at the
 * database without source-range bookkeeping.
 */
export class DuckDBUsageFactStore implements UsageFactSink {
  private readonly executor: TelemetryQueryExecutor;
  private readonly tableName: string;

  constructor(opts: DuckDBUsageFactStoreOptions) {
    this.executor = opts.executor;
    this.tableName = opts.usageFactsTable ?? DEFAULT_USAGE_FACTS_TABLE;
  }

  async appendUsageFacts(input: UsageFactAppendInput): Promise<void> {
    const rows = input.rows;
    if (rows.length === 0) return;
    for (const row of rows) {
      if (row.organization_id !== input.organizationId) {
        throw new Error('Usage fact rows must match the append organization id');
      }
    }
    await executeRequiredTelemetryTransaction(this.executor, 'appendUsageFacts', async (executor) =>
      executeDuckDbInsertOrIgnoreInChunks(
        async (query) => {
          await executor.execute(query);
        },
        this.tableName,
        USAGE_FACT_COLUMNS,
        rows as readonly Record<string, unknown>[],
      ),
    );
  }
}

export function createDuckDBUsageFactStore(opts: DuckDBUsageFactStoreOptions): UsageFactSink {
  return new DuckDBUsageFactStore(opts);
}
