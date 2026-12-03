import { describe, expect, it } from 'vitest';
import {
  compileQuestionMarkSql,
  executeRequiredTelemetryTransaction,
  type TelemetryQueryExecutor,
} from './query-executor.js';

describe('compileQuestionMarkSql', () => {
  it('numbers placeholders without rewriting quoted question marks', () => {
    const compiled = compileQuestionMarkSql(
      `SELECT '?' AS literal, "column?" FROM spans WHERE project_id = ? AND name = 'it''s ?'`,
      ['project_1'],
    );

    expect(compiled).toEqual({
      sql: `SELECT '?' AS literal, "column?" FROM spans WHERE project_id = $1 AND name = 'it''s ?'`,
      params: ['project_1'],
    });
  });

  it('rejects placeholder and parameter count mismatches', () => {
    expect(() => compileQuestionMarkSql('SELECT ?', [])).toThrow(
      'Compiled SQL placeholder count mismatch: expected 0, found 1',
    );
  });
});

describe('executeRequiredTelemetryTransaction', () => {
  it('rejects executors without transaction support before executing the mutation', async () => {
    let executeCalls = 0;
    const executor: TelemetryQueryExecutor = {
      async execute() {
        executeCalls += 1;
        return { rows: [] };
      },
    };

    await expect(
      executeRequiredTelemetryTransaction(executor, 'testMutation', async (transaction) => {
        await transaction.execute({ sql: 'DELETE FROM spans', params: [] });
      }),
    ).rejects.toThrow('testMutation requires a telemetry executor with transaction support');
    expect(executeCalls).toBe(0);
  });
});
