import { describe, expect, it, vi } from 'vitest';
import {
  createWorkerBasinSqlExecutor,
  inlineBasinSqlParams,
  isBasinSqlMissingTableError,
  cloudflareBasinSqlConnectionFingerprint,
} from './basin-sql-executor.js';

const baseConfig = {
  kind: 'cloudflare-basin-sql' as const,
  accountId: 'account_1',
  bucketName: 'telemetry-bucket',
  namespace: 'provon',
  apiToken: 'secret-token',
  spansTable: 'spans',
  logsTable: 'logs',
  metricsTable: 'metrics',
};

describe('worker Basin SQL executor', () => {
  it('inlines trusted query parameters for the Basin SQL HTTP API', () => {
    expect(
      inlineBasinSqlParams({
        sql: 'SELECT * FROM spans WHERE project_id = $1 AND start_ms >= $2 AND error = $3',
        params: ["proj_'1", 42, false],
      }),
    ).toBe(
      "SELECT * FROM spans WHERE project_id = 'proj_''1' AND start_ms >= 42 AND error = FALSE",
    );
  });

  it('does not replace shorter placeholders inside longer placeholders', () => {
    expect(
      inlineBasinSqlParams({
        sql: 'SELECT $1 AS first, $10 AS tenth',
        params: ['one', 2, 3, 4, 5, 6, 7, 8, 9, 'ten'],
      }),
    ).toBe("SELECT 'one' AS first, 'ten' AS tenth");
  });

  it('does not rewrite placeholder-looking text inside parameter literals', () => {
    expect(
      inlineBasinSqlParams({
        sql: 'SELECT $1 AS first, $2 AS literal',
        params: ['one', '$1'],
      }),
    ).toBe("SELECT 'one' AS first, '$1' AS literal");
  });

  it('posts warehouse and SQL to the Cloudflare Basin SQL endpoint', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: true,
            result: { schema: [{ name: 'count' }], rows: [{ count: 2 }] },
          }),
          { status: 200 },
        ),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    const result = await executor.execute<{ count: number }>({
      sql: 'SELECT COUNT(*) AS count FROM spans WHERE project_id = $1',
      params: ['project_1'],
    });

    expect(result.rows).toEqual([{ count: 2 }]);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.sql.cloudflarestorage.com/api/v1/accounts/account_1/basin-sql/query/telemetry-bucket',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          warehouse: 'account_1_telemetry-bucket',
          query: "SELECT COUNT(*) AS count FROM spans WHERE project_id = 'project_1'",
        }),
      }),
    );
  });

  it('appends the basin-sql path even when apiBaseUrl is overridden', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, result: { rows: [] } }), { status: 200 }),
    );
    const executor = createWorkerBasinSqlExecutor(
      { ...baseConfig, apiBaseUrl: 'https://sql.example.internal/' },
      fetchImpl as unknown as typeof fetch,
    );

    await executor.execute({ sql: 'SELECT 1', params: [] });

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://sql.example.internal/api/v1/accounts/account_1/basin-sql/query/telemetry-bucket',
      expect.anything(),
    );
  });

  it('removes no-op OFFSET 0 clauses unsupported by Basin SQL', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, result: { rows: [] } }), { status: 200 }),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    await executor.execute({ sql: 'SELECT * FROM spans LIMIT 10 OFFSET 0', params: [] });

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({
          warehouse: 'account_1_telemetry-bucket',
          query: 'SELECT * FROM spans LIMIT 10',
        }),
      }),
    );
  });

  it('rejects mutating SQL before calling the API', async () => {
    const fetchImpl = vi.fn();
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    await expect(
      executor.execute({ sql: 'DELETE FROM spans WHERE project_id = $1', params: ['project_1'] }),
    ).rejects.toThrow('read-only');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects oversized successful responses before JSON parsing', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('', {
          status: 200,
          headers: { 'content-length': String(17 * 1024 * 1024) },
        }),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    await expect(executor.execute({ sql: 'SELECT * FROM spans', params: [] })).rejects.toThrow(
      'response exceeded',
    );
  });

  it('truncates oversized error bodies', async () => {
    const fetchImpl = vi.fn(async () => new Response('x'.repeat(10_000), { status: 500 }));
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    await expect(executor.execute({ sql: 'SELECT * FROM spans', params: [] })).rejects.toThrow(
      '[truncated]',
    );
  });

  it('rejects a 200 body missing the success flag instead of returning empty results', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    await expect(executor.execute({ sql: 'SELECT 1', params: [] })).rejects.toThrow(
      'success" flag',
    );
  });

  it('rejects a failure body with joined error codes and messages', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: false,
            errors: [
              { code: 40004, message: 'unknown column' },
              { code: 40003, message: 'syntax error' },
            ],
          }),
          { status: 200 },
        ),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    await expect(executor.execute({ sql: 'SELECT bad', params: [] })).rejects.toThrow(
      '40004: unknown column; 40003: syntax error',
    );
  });

  it('rejects a 200 body whose result.rows is not an array', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, result: { rows: 'nope' } }), { status: 200 }),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    await expect(executor.execute({ sql: 'SELECT 1', params: [] })).rejects.toThrow(
      'result.rows" is not an array',
    );
  });

  it('returns rows keyed by schema field names without reprojecting', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: true,
            result: {
              schema: [{ name: 'project_id' }, { name: 'ts' }],
              rows: [{ project_id: 'p1', ts: null }],
              metrics: { bytes_scanned: 1024, files_scanned: 1 },
            },
          }),
          { status: 200 },
        ),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    const result = await executor.execute({ sql: 'SELECT 1', params: [] });
    expect(result.rows).toEqual([{ project_id: 'p1', ts: null }]);
  });

  it('fingerprints without leaking the API token', () => {
    const fingerprint = cloudflareBasinSqlConnectionFingerprint(baseConfig);

    expect(fingerprint).toContain('cloudflare-basin-sql');
    expect(fingerprint).toContain('telemetry-bucket');
    expect(fingerprint).not.toContain('secret-token');
  });

  it('classifies a 200 success:false envelope missing-table error', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: false,
            errors: [{ code: 40004, message: 'Iceberg table not found: provon_telemetry.spans' }],
          }),
          { status: 200 },
        ),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    const err = await executor.execute({ sql: 'SELECT 1 FROM spans', params: [] }).catch((e) => e);
    expect(isBasinSqlMissingTableError(err, 'spans')).toBe(true);
    expect(isBasinSqlMissingTableError(err, 'logs')).toBe(false);
  });

  it('does not classify 200 success:false generic errors as missing-table', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: false,
            errors: [{ code: 40003, message: 'syntax error near spans' }],
          }),
          { status: 200 },
        ),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    const err = await executor.execute({ sql: 'BAD SQL', params: [] }).catch((e) => e);
    expect(isBasinSqlMissingTableError(err, 'spans')).toBe(false);
  });

  it('never classifies 401/403 auth failures as missing-table', async () => {
    const fetchImpl = vi.fn(async () => new Response('token lacks permission', { status: 403 }));
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    const err = await executor.execute({ sql: 'SELECT 1 FROM spans', params: [] }).catch((e) => e);
    expect(isBasinSqlMissingTableError(err, 'spans')).toBe(false);
  });

  it('classifies non-auth HTTP error bodies with table-not-found text', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('Iceberg table not found: provon_telemetry.spans', { status: 500 }),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    const err = await executor.execute({ sql: 'SELECT 1 FROM spans', params: [] }).catch((e) => e);
    expect(isBasinSqlMissingTableError(err, 'spans')).toBe(true);
  });

  it('accepts success:true even with an empty errors array', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, errors: [], result: { rows: [{ a: 1 }] } }), {
          status: 200,
        }),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    const result = await executor.execute({ sql: 'SELECT 1', params: [] });
    expect(result.rows).toEqual([{ a: 1 }]);
  });

  it('rejects array row entries (no legacy array-row compat)', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, result: { rows: [[1, 'x']] } }), {
          status: 200,
        }),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    await expect(executor.execute({ sql: 'SELECT 1', params: [] })).rejects.toThrow(
      'entries must be objects',
    );
  });

  it('rejects null or scalar row entries', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, result: { rows: [null, 'oops'] } }), {
          status: 200,
        }),
    );
    const executor = createWorkerBasinSqlExecutor(baseConfig, fetchImpl as unknown as typeof fetch);

    await expect(executor.execute({ sql: 'SELECT 1', params: [] })).rejects.toThrow(
      'entries must be objects',
    );
  });
});
