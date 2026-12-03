import { traceAttachmentBlobKey } from '@provon/observability/trace/blob-keys';
import { describe, expect, it, vi } from 'vitest';
import type { DataRetentionProject } from '@provon/observability/data-retention';
import { blobProjectObjectDatePrefix } from '@provon/observability/blob-keys';
import type { BlobBody } from '../../../observability/src/blob-store.js';
import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { runDuckDBProjectDataRetention } from './duckdb-retention.js';

type RetentionBlobPutInput = { key: string; body: BlobBody } & Record<string, unknown>;

/**
 * Recording BlobStore double for the retention scenario: seed puts, prefix
 * listing and managed-prefix deletion are asserted directly; no storage
 * filter/pagination/fingerprint logic is reimplemented.
 */
function recordingBlobStore() {
  const writes = new Map<string, BlobBody>();
  const put = vi.fn(async (input: RetentionBlobPutInput) => {
    writes.set(input.key, input.body);
    return {
      key: input.key,
      sizeBytes:
        typeof input.body === 'string'
          ? new TextEncoder().encode(input.body).byteLength
          : input.body.byteLength,
      contentHash: 'stub-content-hash',
    };
  });
  const get = vi.fn(async (key: string) => writes.get(key) ?? null);
  async function* listPrefix(prefix: string): AsyncIterable<{ key: string }> {
    for (const key of writes.keys()) {
      if (key.startsWith(prefix)) yield { key };
    }
  }
  const deletePrefix = vi.fn(async (prefix: string) => {
    let deleted = 0;
    for (const key of [...writes.keys()]) {
      if (!key.startsWith(prefix)) continue;
      writes.delete(key);
      deleted += 1;
    }
    return { deleted };
  });
  return { store: { put, get, listPrefix, deletePrefix }, put, get, listPrefix, deletePrefix };
}

describe('runDuckDBProjectDataRetention', () => {
  it('deletes expired projected rows and refreshes affected summaries', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>(query: CompiledSqlQuery): Promise<{ rows: T[] }> {
        queries.push(query);
        let rows: unknown[] = [];
        if (query.sql.includes('SELECT DISTINCT affected.project_id, affected.trace_id')) {
          rows = [{ project_id: 'project_a', trace_id: 'trace_old_a' }];
        } else if (query.sql.includes('SELECT count(*) AS count')) {
          rows = [{ count: 2 }];
        } else if (
          query.sql.includes('SELECT trace_id, conversation_id, user_id, started_at') &&
          query.sql.includes('FROM "trace_summaries"')
        ) {
          rows = [
            {
              trace_id: 'trace_old_a',
              conversation_id: 'conversation_old_a',
              user_id: 'user_old_a',
              started_at: 1000,
            },
          ];
        }
        return { rows: rows as T[] };
      },
      async transaction(fn) {
        return fn(executor);
      },
    };
    const projects: DataRetentionProject[] = [
      retentionProject('project_a', 1000),
      retentionProject('project_b', 2000),
    ];

    const result = await runDuckDBProjectDataRetention(projects, { executor });

    expect(result.projectsProcessed).toBe(2);
    expect(result.rowsDeleted.spans).toBe(2);
    expect(result.rowsDeleted.logs).toBe(2);
    expect(result.rowsDeleted.metrics).toBe(2);
    expect(queries.length).toBeGreaterThan(6);
    expect(queries.filter((query) => query.sql.includes('SELECT count(*) AS count'))).toHaveLength(
      4,
    );
    expect(queries.every((query) => !query.sql.includes('RETURNING target.project_id'))).toBe(true);
    expect(
      queries.some(
        (query) =>
          query.sql.includes('SELECT DISTINCT affected.project_id, affected.trace_id') &&
          query.sql.includes('FROM "spans" AS s') &&
          query.sql.includes('FROM "trace_summaries" AS ts'),
      ),
    ).toBe(true);

    const parentDeletes = queries.filter(
      (query) =>
        query.sql.includes('DELETE FROM "spans" AS target') ||
        query.sql.includes('DELETE FROM "logs" AS target') ||
        query.sql.includes('DELETE FROM "metrics" AS target') ||
        query.sql.includes('DELETE FROM "usage_facts" AS target'),
    );
    expect(parentDeletes).toHaveLength(4);
    expect(
      queries.some(
        (query) =>
          query.sql.includes('DELETE FROM "usage_facts" AS target') &&
          query.sql.includes('target.occurred_at'),
      ),
    ).toBe(true);
    expect(parentDeletes.every((query) => query.sql.includes('USING expired_projects'))).toBe(true);
    expect(queries.every((query) => !query.sql.includes('_payloads'))).toBe(true);
    expect(
      queries.some(
        (query) =>
          query.sql.includes('DELETE FROM "trace_summaries"') &&
          query.sql.includes('WITH "target_trace_ids"') &&
          query.sql.includes('trace_id IN (SELECT "target_trace_ids"."trace_id"'),
      ),
    ).toBe(true);
    expect(queries.some((query) => query.sql.includes('time_bucket_aggregates'))).toBe(false);
  });

  it('deletes expired managed telemetry blob prefixes', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>(query: CompiledSqlQuery): Promise<{ rows: T[] }> {
        const rows = query.sql.includes('SELECT count(*) AS count') ? [{ count: 0 }] : [];
        return { rows: rows as T[] };
      },
      async transaction(fn) {
        return fn(executor);
      },
    };
    const { store: blobStore } = recordingBlobStore();
    const expiredKey = traceAttachmentBlobKey({
      projectId: 'project_a',
      timeMs: Date.UTC(1970, 0, 1),
      contentHash: 'old_attachment',
    });
    const retainedKey = traceAttachmentBlobKey({
      projectId: 'project_a',
      timeMs: Date.UTC(1970, 0, 2),
      contentHash: 'retained_attachment',
    });
    const expiredSnapshotKey = `${blobProjectObjectDatePrefix({
      projectId: 'project_a',
      timeMs: Date.UTC(1970, 0, 1),
      objectKind: 'conversation-evidence-snapshots',
    })}snapshot.json`;
    const unmanagedKey = `${blobProjectObjectDatePrefix({
      projectId: 'project_a',
      timeMs: Date.UTC(1970, 0, 1),
      objectKind: 'unmanaged',
    })}object.json`;
    await blobStore.put({
      projectId: 'project_a',
      key: expiredKey,
      objectKind: 'trace-attachments',
      contentType: 'image/png',
      body: new Uint8Array([1]),
      createdAt: Date.UTC(1970, 0, 1),
    });
    await blobStore.put({
      projectId: 'project_a',
      key: retainedKey,
      objectKind: 'trace-attachments',
      contentType: 'image/png',
      body: new Uint8Array([2]),
      createdAt: Date.UTC(1970, 0, 2),
    });
    await blobStore.put({ key: expiredSnapshotKey, body: '{}' });
    await blobStore.put({ key: unmanagedKey, body: '{}' });

    const result = await runDuckDBProjectDataRetention(
      [retentionProject('project_a', Date.UTC(1970, 0, 2))],
      { executor, blobStore },
    );

    expect(result.rowsDeleted.blobs).toBe(2);
    await expect(blobStore.get(expiredKey)).resolves.toBeNull();
    await expect(blobStore.get(expiredSnapshotKey)).resolves.toBeNull();
    await expect(blobStore.get(unmanagedKey)).resolves.toBe('{}');
    await expect(blobStore.get(retainedKey)).resolves.toEqual(new Uint8Array([2]));
  });

  it('runs each table deletion in its own transaction', async () => {
    let transactionCalls = 0;
    const queries: CompiledSqlQuery[] = [];
    const txExecutor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>(query: CompiledSqlQuery): Promise<{ rows: T[] }> {
        queries.push(query);
        const rows = query.sql.includes('SELECT count(*) AS count') ? [{ count: 0 }] : [];
        return { rows: rows as T[] };
      },
    };
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        // Read-only affected-trace query runs outside any transaction.
        if (query.sql.includes('SELECT DISTINCT affected.project_id, affected.trace_id')) {
          return { rows: [] };
        }
        throw new Error('retention deletes should use the transaction executor');
      },
      async transaction(fn) {
        transactionCalls += 1;
        return fn(txExecutor);
      },
    };

    const result = await runDuckDBProjectDataRetention([retentionProject('project_a', 1000)], {
      executor,
    });

    // spans, logs, metrics, usage facts, summary refresh — each in its own transaction.
    expect(transactionCalls).toBe(5);
    expect(result.rowsDeleted.spans).toBe(0);
    expect(queries.some((query) => query.sql.includes('SELECT count(*) AS count'))).toBe(true);
  });

  it('completes without transaction support by catching per-table failures', async () => {
    let executeCalls = 0;
    const executor: TelemetryQueryExecutor = {
      async execute() {
        executeCalls += 1;
        return { rows: [] };
      },
    };

    // With per-table transactions wrapped in try/catch, a missing transaction
    // method does not reject the whole run — each table deletion fails
    // independently and is logged.
    const result = await runDuckDBProjectDataRetention([retentionProject('project_a', 1000)], {
      executor,
    });

    expect(result.projectsProcessed).toBe(1);
    expect(result.rowsDeleted.spans).toBe(0);
    expect(result.rowsDeleted.logs).toBe(0);
    expect(result.rowsDeleted.metrics).toBe(0);
    // Read-only affected-trace query runs before the first transaction.
    expect(executeCalls).toBe(1);
  });
});

function retentionProject(projectId: string, cutoffMs: number): DataRetentionProject {
  return {
    projectId,
    organizationId: `org_${projectId}`,
    retentionDays: 30,
    cutoffMs,
  };
}
