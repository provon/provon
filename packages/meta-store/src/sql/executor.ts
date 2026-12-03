export interface SqlStatement {
  readonly sql: string;
  readonly args?: readonly unknown[] | Record<string, unknown>;
}

export interface SqlResult {
  readonly columns: readonly string[];
  readonly rows: Array<Record<string, unknown>>;
  readonly rowsAffected: number;
  readonly lastInsertRowid?: bigint;
}

export interface SqlExecutor {
  execute(statement: string | SqlStatement): Promise<SqlResult>;
  batch(
    statements: readonly SqlStatement[],
    mode?: 'write' | 'read' | 'deferred',
  ): Promise<SqlResult[]>;
}
