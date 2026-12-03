import type { Client, InArgs, InStatement, ResultSet, TransactionMode } from '@libsql/client';
import type { SqlExecutor, SqlResult, SqlStatement } from './executor.js';

export function createLibsqlSqlExecutor(client: Client): SqlExecutor {
  return {
    execute(statement) {
      return execute(client, statement).then(toSqlResult);
    },
    batch(statements, mode) {
      const input = statements.map(toInStatement);
      return (mode === undefined ? client.batch(input) : client.batch(input, mode)).then(
        (results) => results.map(toSqlResult),
      );
    },
  };
}

function execute(client: Client, statement: string | SqlStatement): Promise<ResultSet> {
  return typeof statement === 'string'
    ? client.execute(statement)
    : client.execute(toInStatement(statement));
}

function toInStatement(statement: SqlStatement): InStatement {
  return statement.args === undefined
    ? statement.sql
    : { sql: statement.sql, args: statement.args as InArgs };
}

function toSqlResult(result: ResultSet): SqlResult {
  return {
    columns: result.columns,
    rows: result.rows as Array<Record<string, unknown>>,
    rowsAffected: result.rowsAffected,
    ...(result.lastInsertRowid === undefined ? {} : { lastInsertRowid: result.lastInsertRowid }),
  };
}

export function asTransactionMode(mode: 'write' | 'read' | 'deferred'): TransactionMode {
  return mode;
}
