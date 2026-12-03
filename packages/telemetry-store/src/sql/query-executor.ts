import type { SQL } from 'drizzle-orm';
// Import the dialect implementation directly instead of the `drizzle-orm/pg-core`
// barrel. The barrel re-exports every PostgreSQL column type (integer, text,
// jsonb, inet, ranges, vector extensions, ...), none of which are needed to
// compile an existing `SQL` object to `$n` placeholders. Deep-importing the
// dialect keeps those column modules out of the Workers bundle while producing
// byte-identical compiled SQL.
import { PgDialect } from 'drizzle-orm/pg-core/dialect';

/**
 * Runtime-agnostic representation of a compiled SQL statement that telemetry
 * backends can execute without depending on Drizzle.
 */
export interface CompiledSqlQuery {
  readonly sql: string;
  readonly params: readonly unknown[];
}

export interface TelemetryQueryExecutionOptions {
  readonly signal?: AbortSignal;
}

export interface TelemetryTransactionExecutor {
  execute<T = Record<string, unknown>>(
    query: CompiledSqlQuery,
    options?: TelemetryQueryExecutionOptions,
  ): Promise<{ rows: T[] }>;
}

/**
 * Source-agnostic telemetry SQL execution port implemented by runtime adapters.
 */
export interface TelemetryQueryExecutor extends TelemetryTransactionExecutor {
  transaction?<T>(fn: (executor: TelemetryTransactionExecutor) => Promise<T>): Promise<T>;
}

/**
 * Drizzle does not ship a DuckDB dialect. telemetry-store only uses Drizzle's
 * SQL template object for parameter binding and fragment composition, then
 * compiles it with PostgreSQL-style placeholders. Concrete runtime adapters
 * translate placeholders when their backend requires a different form.
 */
const dialect = new PgDialect();

export function compileSqlObject(query: SQL): CompiledSqlQuery {
  const compiled = dialect.sqlToQuery(query);
  return { sql: compiled.sql, params: compiled.params };
}

export function compileQuestionMarkSql(
  query: string,
  params: readonly unknown[],
): CompiledSqlQuery {
  let parameterIndex = 0;
  let quote: "'" | '"' | null = null;
  let compiled = '';

  for (let index = 0; index < query.length; index += 1) {
    const character = query[index]!;
    compiled += character;

    if (quote) {
      if (character !== quote) continue;
      if (query[index + 1] === quote) {
        compiled += query[index + 1];
        index += 1;
      } else {
        quote = null;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character !== '?') continue;
    parameterIndex += 1;
    compiled = `${compiled.slice(0, -1)}$${parameterIndex}`;
  }

  if (parameterIndex !== params.length) {
    throw new Error(
      `Compiled SQL placeholder count mismatch: expected ${params.length}, found ${parameterIndex}`,
    );
  }
  return { sql: compiled, params };
}

export async function executeRequiredTelemetryTransaction<T>(
  executor: TelemetryQueryExecutor,
  operation: string,
  fn: (executor: TelemetryTransactionExecutor) => Promise<T>,
): Promise<T> {
  if (!executor.transaction) {
    throw new Error(`${operation} requires a telemetry executor with transaction support`);
  }
  return executor.transaction(fn);
}
