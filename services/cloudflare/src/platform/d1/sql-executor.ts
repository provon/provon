import type { SqlExecutor, SqlResult, SqlStatement } from '@provon/meta-store/sql/executor';

export interface WorkerD1SqlExecutorBindings {
  PROVON_META_DB?: D1Database;
}

export function createD1SqlExecutor(db: D1Database): SqlExecutor {
  return {
    async execute(statement) {
      return executeD1Statement(db, statement);
    },
    async batch(statements) {
      const prepared = statements.map((statement) => {
        const normalized = normalizeStatement(statement);
        return db.prepare(normalized.sql).bind(...normalized.args);
      });
      const results = await db.batch(prepared);
      return results.map(d1ResultToSqlResult);
    },
  };
}

export function createRequiredD1SqlExecutor(
  env: WorkerD1SqlExecutorBindings,
  errorPrefix = 'Provon worker configuration is invalid',
): SqlExecutor {
  if (!env.PROVON_META_DB) {
    throw new Error(`${errorPrefix}: Missing required config: PROVON_META_DB`);
  }
  return createD1SqlExecutor(env.PROVON_META_DB);
}

async function executeD1Statement(
  db: D1Database,
  statement: string | SqlStatement,
): Promise<SqlResult> {
  const normalized = normalizeStatement(statement);
  const prepared = db.prepare(normalized.sql).bind(...normalized.args);
  const result = normalized.expectsRows ? await prepared.all() : await prepared.run();
  return d1ResultToSqlResult(result);
}

function normalizeStatement(statement: string | SqlStatement): {
  sql: string;
  args: unknown[];
  expectsRows: boolean;
} {
  if (typeof statement === 'string') {
    return { sql: statement, args: [], expectsRows: statementExpectsRows(statement) };
  }
  if (statement.args !== undefined && !Array.isArray(statement.args)) {
    throw new Error('D1 SqlExecutor adapter only supports positional SQL args');
  }
  return {
    sql: statement.sql,
    args: statement.args === undefined ? [] : [...statement.args],
    expectsRows: statementExpectsRows(statement.sql),
  };
}

export function statementExpectsRows(sql: string): boolean {
  const first = sql.trimStart().split(/\s+/, 1)[0]?.toLowerCase();
  if (first === 'select' || first === 'pragma' || first === 'with') return true;
  return (
    (first === 'insert' || first === 'update' || first === 'delete' || first === 'replace') &&
    /\breturning\b/i.test(sql)
  );
}

function d1ResultToSqlResult(result: D1Result<unknown>): SqlResult {
  return {
    columns: [],
    rows: normalizeRows(result.results ?? []),
    rowsAffected: rowsAffected(result),
  };
}

function normalizeRows(rows: unknown[]): Record<string, unknown>[] {
  return rows.map((row) => {
    if (row && typeof row === 'object' && !Array.isArray(row)) {
      return row as Record<string, unknown>;
    }
    return { value: row };
  });
}

function rowsAffected(result: D1Result): number {
  const changes = result.meta['changes'];
  return typeof changes === 'number' ? changes : 0;
}
