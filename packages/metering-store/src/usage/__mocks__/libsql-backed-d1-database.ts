/**
 * Test stub for the D1Database port: wraps an in-memory libSQL client into the
 * D1 shape so the D1 ledger adapter can run under Node tests without a real D1
 * binding. Only neighboring test files import it by relative path; it never
 * enters the production build, and production D1 bindings are provided by the
 * Cloudflare runtime.
 */
import type { Client, InStatement, InValue, ResultSet } from '@libsql/client';

export class LibsqlBackedD1Database {
  constructor(private readonly client: Client) {}

  prepare(sql: string): LibsqlBackedD1PreparedStatement {
    return new LibsqlBackedD1PreparedStatement(this.client, sql, []);
  }

  async batch(statements: LibsqlBackedD1PreparedStatement[]): Promise<D1Result[]> {
    return (
      await this.client.batch(
        statements.map((statement) => statement.toStatement()),
        'write',
      )
    ).map(toD1Result);
  }
}

export class LibsqlBackedD1PreparedStatement {
  constructor(
    private readonly client: Client,
    private readonly sql: string,
    private readonly args: InValue[],
  ) {}

  bind(...args: unknown[]): LibsqlBackedD1PreparedStatement {
    return new LibsqlBackedD1PreparedStatement(this.client, this.sql, args as InValue[]);
  }

  toStatement(): InStatement {
    return { sql: this.sql, args: this.args };
  }

  async run(): Promise<D1Result> {
    return toD1Result(await this.execute());
  }

  async all(): Promise<D1Result> {
    return toD1Result(await this.execute());
  }

  async raw(): Promise<unknown[][]> {
    const result = await this.execute();
    return result.rows.map((row) => result.columns.map((column) => row[column]));
  }

  private execute(): Promise<ResultSet> {
    return this.client.execute({ sql: this.sql, args: this.args });
  }
}

function toD1Result(result: ResultSet): D1Result {
  return {
    success: true,
    results: result.rows.map((row) =>
      Object.fromEntries(result.columns.map((column) => [column, row[column]])),
    ),
    meta: {
      duration: 0,
      changes: result.rowsAffected,
      last_row_id: Number(result.lastInsertRowid ?? 0n),
      changed_db: result.rowsAffected > 0,
      size_after: 0,
      rows_read: result.rows.length,
      rows_written: result.rowsAffected,
    },
  };
}
