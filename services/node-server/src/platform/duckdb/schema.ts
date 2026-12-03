import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { TelemetryQueryExecutor } from '@provon/telemetry-store/sql/query-executor';

const TELEMETRY_SCHEMA_SPECIFIER =
  '@provon/telemetry-store/duckdb/migrations/0001_init_telemetry.sql';

const initializedExecutors = new WeakMap<TelemetryQueryExecutor, TelemetryQueryExecutor>();
const schemaReadyByExecutor = new WeakMap<TelemetryQueryExecutor, Promise<void>>();
let schemaStatements: Promise<readonly string[]> | null = null;

export function createSchemaInitializedDuckDBExecutor(
  executor: TelemetryQueryExecutor,
): TelemetryQueryExecutor {
  const existing = initializedExecutors.get(executor);
  if (existing) return existing;

  const initialized: TelemetryQueryExecutor = {
    async execute(query, options) {
      await ready(executor);
      return executor.execute(query, options);
    },
  };

  if (executor.transaction) {
    initialized.transaction = async (fn) => {
      await ready(executor);
      return executor.transaction?.(fn) ?? fn(executor);
    };
  }

  initializedExecutors.set(executor, initialized);
  initializedExecutors.set(initialized, initialized);
  return initialized;
}

export async function ensureDuckDBTelemetrySchema(executor: TelemetryQueryExecutor): Promise<void> {
  for (const statement of await loadTelemetrySchemaStatements()) {
    await executor.execute({ sql: statement, params: [] });
  }
}

async function ready(executor: TelemetryQueryExecutor): Promise<void> {
  const existing = schemaReadyByExecutor.get(executor);
  if (existing) return existing;

  const next = ensureDuckDBTelemetrySchema(executor).catch((error) => {
    if (schemaReadyByExecutor.get(executor) === next) {
      schemaReadyByExecutor.delete(executor);
    }
    throw error;
  });
  schemaReadyByExecutor.set(executor, next);
  return next;
}

async function loadTelemetrySchemaStatements(): Promise<readonly string[]> {
  schemaStatements ??= (async () => {
    const schemaUrl = import.meta.resolve(TELEMETRY_SCHEMA_SPECIFIER);
    const sqlText = await readFile(fileURLToPath(schemaUrl), 'utf8');
    return sqlText
      .split(';')
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
  })();
  return schemaStatements;
}
