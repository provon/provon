import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { type DiagnosticRunTask } from '@provon/api/diagnostics/tasks';
import { coordinateSqliteClient } from '../client.js';
import { applyJobsDbMigrations } from '../migrations/jobs.js';
import { LibsqlDiagnosticsQueue } from './diagnostics.js';

const TEST_PROJECT_ID = 'protest';

const TEST_KIND = 'diagnostic.rule' as const;

type JobsTestDatabase = { openClient(): Promise<Client>; close(): Promise<void> };
const databases: JobsTestDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.close()));
});

describe('LibsqlDiagnosticsQueue', () => {
  it('fences expired receipts across reclaim and promotes newer work after a failed execution', async () => {
    const database = await testDatabase();
    let now = 100;
    const queue = new LibsqlDiagnosticsQueue({
      client: await database.openClient(),
      now: () => now,
    });
    await queue.dispatch(job('first', 100));
    const [first] = await queue.claim({ max: 1, lockMs: 100 });
    now = 200;
    const [second] = await queue.claim({ max: 1, lockMs: 100 });
    expect(second?.attempts).toBe(2);
    await queue.ack(first!);
    await queue.nack(first!, { error: 'late failure' });
    await expect(queue.renew(first!, { lockMs: 100 })).resolves.toBe(false);
    await expect(queue.claim({ max: 1, lockMs: 100 })).resolves.toEqual([]);
    await queue.dispatch(job('next', 200));
    await queue.nack(second!, { error: 'failed', retryable: false });
    const [next] = await queue.claim({ max: 1, lockMs: 100 });
    expect(next?.job.revision).toBe('next');
    expect(next?.attempts).toBe(1);
  });

  it('coalesces pending revisions by scope and executes only the latest revision', async () => {
    const queue = await createQueue();
    const first = job('revision-1', 100);
    const latest = job('revision-2', 200);

    await expect(queue.dispatch(first)).resolves.toEqual({ scheduled: true });
    await expect(queue.dispatch(first)).resolves.toEqual({ scheduled: false });
    await expect(queue.dispatch(latest)).resolves.toEqual({
      scheduled: true,
      supersededJobs: [first],
    });
    const claims = await queue.claim({ max: 10, lockMs: 1_000, nowMs: 200 });
    expect(claims).toHaveLength(1);
    expect(claims[0]?.job.revision).toBe('revision-2');
  });

  it('preserves a newer revision that arrives while an older revision is running', async () => {
    const queue = await createQueue();
    await queue.dispatch(job('revision-1', 100));
    const [first] = await queue.claim({ max: 1, lockMs: 1_000, nowMs: 100 });
    await queue.dispatch(job('revision-2', 200));
    await queue.ack(first!);
    const claims = await queue.claim({ max: 1, lockMs: 1_000, nowMs: 200 });
    expect(claims[0]?.job.revision).toBe('revision-2');
  });

  it('allows the same revision to be scheduled again after retry exhaustion', async () => {
    const database = await testDatabase();
    const queue = new LibsqlDiagnosticsQueue({
      client: await database.openClient(),
      maxAttempts: 1,
      now: () => 100,
    });
    const retry = job('revision-1', 100);
    await queue.dispatch(retry);
    const [claim] = await queue.claim({ max: 1, lockMs: 1_000, nowMs: 100 });
    await queue.nack(claim!, { error: 'model unavailable', nowMs: 101 });
    await expect(queue.dispatch(retry)).resolves.toEqual({ scheduled: true });
    await expect(queue.claim({ max: 1, lockMs: 1_000, nowMs: 101 })).resolves.toEqual([
      expect.objectContaining({
        job: expect.objectContaining({ revision: 'revision-1' }),
        attempts: 1,
      }),
    ]);
  });

  it('dead-letters a non-retryable failure immediately', async () => {
    const queue = await createQueue();
    await queue.dispatch(job('revision-1', 100));
    const [claim] = await queue.claim({ max: 1, lockMs: 1_000, nowMs: 100 });

    await queue.nack(claim!, {
      error: 'no upstream configured',
      retryable: false,
      nowMs: 101,
    });

    await expect(queue.claim({ max: 1, lockMs: 1_000, nowMs: 10_000 })).resolves.toEqual([]);
    await expect(queue.dispatch(job('revision-1', 100))).resolves.toEqual({ scheduled: true });
  });

  it('dead-letters an incompatible persisted record without blocking new work', async () => {
    const database = await testDatabase();
    const client = await database.openClient();
    const staleJob = { ...job('stale-revision', 50), ruleIds: [] };
    await client.execute({
      sql: `INSERT INTO conversation_analysis_jobs (
          record_key, payload_version, payload, status, next_run_at, locked_until,
          receipt, completed_at, updated_at
        ) VALUES (?, 1, ?, 'pending', 50, NULL, NULL, NULL, 50)`,
      args: [
        staleJob.scopeKey,
        JSON.stringify({
          job: staleJob,
          nextJob: null,
          status: 'pending',
          attempts: 7,
          maxAttempts: 11,
          nextRunAt: 50,
          lockedUntil: null,
          receipt: null,
          lastError: 'no upstream configured',
          completedAt: null,
        }),
      ],
    });
    const queue = new LibsqlDiagnosticsQueue({
      client,
      now: () => 100,
    });

    await expect(queue.claim({ max: 1, lockMs: 1_000, nowMs: 100 })).resolves.toEqual([]);
    const invalidRecord = await client.execute({
      sql: `SELECT status, failure_code, failure_message
        FROM conversation_analysis_jobs
        WHERE record_key = ?`,
      args: [staleJob.scopeKey],
    });
    expect(invalidRecord.rows[0]).toMatchObject({
      status: 'dead_letter',
      failure_code: 'unsupported_payload',
      failure_message: `Invalid diagnostics queue record: ${staleJob.scopeKey}`,
    });

    await expect(queue.dispatch(job('current-revision', 100))).resolves.toEqual({
      scheduled: true,
    });
    await expect(queue.claim({ max: 1, lockMs: 1_000, nowMs: 100 })).resolves.toEqual([
      expect.objectContaining({
        job: expect.objectContaining({ revision: 'current-revision' }),
      }),
    ]);
  });
});

async function createQueue(): Promise<LibsqlDiagnosticsQueue> {
  const database = await testDatabase();
  return new LibsqlDiagnosticsQueue({
    client: await database.openClient(),
    now: () => 100,
  });
}

async function createJobsDatabase(): Promise<JobsTestDatabase> {
  const directory = await mkdtemp(join(tmpdir(), 'provon-jobs-'));
  const url = `file:${join(directory, 'jobs.db')}`;
  const clients: Client[] = [];
  return {
    async openClient() {
      const client = await coordinateSqliteClient(createClient({ url }));
      await applyJobsDbMigrations(client);
      clients.push(client);
      return client;
    },
    async close() {
      for (const client of clients.splice(0)) client.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function testDatabase(): Promise<JobsTestDatabase> {
  const database = await createJobsDatabase();
  databases.push(database);
  return database;
}

function job(revision: string, availableAt: number): DiagnosticRunTask {
  return {
    kind: TEST_KIND,

    id: `job:${revision}`,
    scopeKey: 'scope-1',
    revision,
    projectId: TEST_PROJECT_ID,
    ruleIds: ['rule-1'],
    conversationId: 'conversation-1',
    traceIds: ['trace-1'],
    evidenceSnapshotRef: `snapshot:${revision}`,
    evidenceSnapshotRevision: revision,
    activityWatermark: availableAt,
    origin: 'automatic',
    availableAt,
    createdAt: availableAt,
  };
}
