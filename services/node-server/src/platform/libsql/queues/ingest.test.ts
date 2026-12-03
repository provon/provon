import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import type { ClaimedIngestJob, IngestJob } from '@provon/observability/ingest/queue';
import { IngestBackpressureError } from '@provon/observability/ingest/queue';
import { coordinateSqliteClient } from '../client.js';
import { applyJobsDbMigrations } from '../migrations/jobs.js';
import { LibsqlIngestQueue } from './ingest.js';

const organizationId = 'org_1';
const projectId = 'project_1';

type JobsTestDatabase = { openClient(): Promise<Client>; close(): Promise<void> };
const databases: JobsTestDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.close()));
});

describe('LibsqlIngestQueue', () => {
  it('ignores stale ack after the lease is reclaimed', async () => {
    const database = await testDatabase();
    const workerA = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_a',
      now: () => 1_000,
    });
    const workerB = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_b',
    });
    const workerC = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_c',
    });

    await workerA.enqueue(createIngestJob('ing_stale_ack'));
    const claimA = onlyClaim(await workerA.claim({ max: 1, lockMs: 100, nowMs: 1_000 }));
    const claimB = onlyClaim(await workerB.claim({ max: 1, lockMs: 100, nowMs: 1_101 }));
    expect(claimB).toMatchObject({ id: 'ing_stale_ack', attempts: 2 });
    await workerA.ack(claimA);
    await expect(workerC.claim({ max: 1, lockMs: 100, nowMs: 1_202 })).resolves.toMatchObject([
      { id: 'ing_stale_ack', attempts: 3 },
    ]);
  });

  it('ignores stale nack after the lease is reclaimed', async () => {
    const database = await testDatabase();
    const workerA = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_a',
      retryBaseMs: 1,
      now: () => 1_000,
    });
    const workerB = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_b',
    });
    const workerC = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_c',
    });

    await workerA.enqueue(createIngestJob('ing_stale_nack'));
    const claimA = onlyClaim(await workerA.claim({ max: 1, lockMs: 100, nowMs: 1_000 }));
    const claimB = onlyClaim(await workerB.claim({ max: 1, lockMs: 100, nowMs: 1_101 }));
    await workerA.nack(claimA, { error: 'old worker failed late', nowMs: 1_102 });
    await workerB.ack(claimB);
    await expect(workerC.claim({ max: 1, lockMs: 100, nowMs: 3_000 })).resolves.toEqual([]);
  });

  it('rejects enqueue atomically when a project reaches its pending job cap', async () => {
    const database = await testDatabase();
    const queue = new LibsqlIngestQueue({
      client: await database.openClient(),
      maxPendingJobs: 1,
      now: () => 1_000,
    });
    await queue.enqueue(createIngestJob('ing_accepted'));
    await expect(queue.enqueue(createIngestJob('ing_rejected'))).rejects.toBeInstanceOf(
      IngestBackpressureError,
    );
    await expect(queue.claim({ max: 10, lockMs: 100, nowMs: 1_000 })).resolves.toMatchObject([
      { id: 'ing_accepted' },
    ]);
  });

  it('does not count other projects or dead letters against enqueue admission', async () => {
    const database = await testDatabase();
    const queue = new LibsqlIngestQueue({
      client: await database.openClient(),
      maxPendingJobs: 1,
      maxAttempts: 1,
      now: () => 1_000,
    });
    await queue.enqueue(createIngestJob('ing_dead_letter'));
    const deadLetterClaim = onlyClaim(await queue.claim({ max: 1, lockMs: 100, nowMs: 1_000 }));
    await queue.nack(deadLetterClaim, { error: 'permanent failure', nowMs: 1_000 });
    await queue.enqueue(createIngestJob('ing_other_project', { projectId: 'project_2' }));
    await expect(queue.enqueue(createIngestJob('ing_same_project'))).resolves.toBeUndefined();
  });

  it('cleans expired dead-letter records without deleting live work', async () => {
    const database = await testDatabase();
    const queue = new LibsqlIngestQueue({
      client: await database.openClient(),
      maxAttempts: 1,
      now: () => 1_000,
    });
    await queue.enqueue(createIngestJob('ing_old_dead_letter'));
    const oldClaim = onlyClaim(await queue.claim({ max: 1, lockMs: 100, nowMs: 1_000 }));
    await queue.nack(oldClaim, { error: 'old failure', nowMs: 1_000 });
    await queue.enqueue(createIngestJob('ing_pending'));
    await expect(queue.cleanupCompleted({ olderThanMs: 500, nowMs: 1_600 })).resolves.toBe(1);
    await expect(queue.claim({ max: 10, lockMs: 100, nowMs: 1_600 })).resolves.toMatchObject([
      { id: 'ing_pending' },
    ]);
  });

  it('reports backpressure per project without reading queued payloads', async () => {
    const database = await testDatabase();
    const queue = new LibsqlIngestQueue({
      client: await database.openClient(),
      maxPendingJobs: 2,
      now: () => 1_000,
    });
    await queue.enqueue(createIngestJob('ing_1'));
    await queue.enqueue(createIngestJob('ing_other', { projectId: 'project_2' }));

    await expect(queue.getBackpressure({ projectId, signal: 'traces' })).resolves.toMatchObject({
      isBackpressured: false,
      pendingJobs: 1,
      maxPendingJobs: 2,
    });

    await queue.enqueue(createIngestJob('ing_2'));

    await expect(queue.getBackpressure({ projectId, signal: 'traces' })).resolves.toMatchObject({
      isBackpressured: true,
      pendingJobs: 2,
      retryAfterMs: 60_000,
    });
  });

  it('extends a claimed lease with renew and ignores a reclaimed receipt', async () => {
    const database = await testDatabase();
    const workerA = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_a',
      now: () => 1_000,
    });
    const workerB = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_b',
    });

    await workerA.enqueue(createIngestJob('ing_renew'));
    const claim = onlyClaim(await workerA.claim({ max: 1, lockMs: 100, nowMs: 1_000 }));

    await workerA.renew!([claim], { lockMs: 100, nowMs: 1_050 });

    // Original lease would have expired at 1_100; renewal pushes it to 1_150.
    await expect(workerB.claim({ max: 1, lockMs: 100, nowMs: 1_101 })).resolves.toEqual([]);
    const reclaimed = onlyClaim(await workerB.claim({ max: 1, lockMs: 100, nowMs: 1_151 }));

    // A late renew from the stale owner must not overwrite worker_b's lease.
    await workerA.renew!([claim], { lockMs: 10_000, nowMs: 1_200 });
    await expect(workerA.ack(claim)).resolves.toBeUndefined();
    await expect(workerA.claim({ max: 1, lockMs: 100, nowMs: 1_201 })).resolves.toEqual([]);
    expect(reclaimed.id).toBe('ing_renew');
  });

  it('acks a batch of claims and leaves reclaimed leases untouched', async () => {
    const database = await testDatabase();
    const workerA = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_a',
      now: () => 1_000,
    });
    const workerB = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_b',
    });

    await workerA.enqueue(createIngestJob('ing_1'));
    await workerA.enqueue(createIngestJob('ing_2'));
    const claims = await workerA.claim({ max: 2, lockMs: 100, nowMs: 1_000 });
    expect(claims).toHaveLength(2);
    // worker_b takes over one expired lease before worker_a reports back.
    const reclaimed = onlyClaim(await workerB.claim({ max: 1, lockMs: 100, nowMs: 1_101 }));

    await workerA.ackMany(claims);

    // The job worker_a still owned is gone; the reclaimed one survives so its
    // new owner can finish it.
    await expect(workerB.claim({ max: 10, lockMs: 100, nowMs: 1_500 })).resolves.toMatchObject([
      { id: reclaimed.id },
    ]);
  });
});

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

function onlyClaim(claims: ClaimedIngestJob[]): ClaimedIngestJob {
  const claim = claims[0];
  if (!claim) throw new Error('expected exactly one claimed ingest job');
  expect(claims).toHaveLength(1);
  return claim;
}

function createIngestJob(
  id: string,
  override: Partial<Pick<IngestJob, 'organizationId' | 'projectId'>> = {},
): IngestJob {
  return {
    id,
    organizationId: override.organizationId ?? organizationId,
    projectId: override.projectId ?? projectId,
    signal: 'traces',
    payloadFormat: 'otlp_http_json_v1',
    contentType: 'application/json',
    contentEncoding: 'identity',
    blobKey: `payloads/${id}.json`,
    payloadContentHash: 'sha256',
    idempotencyKey: `project_1:traces:${id}`,
    sizeBytes: 12,
    createdAtMs: 1_000,
  };
}
