import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { afterEach, describe, expect, it } from 'vitest';
import { gatewayTraceSpanInputs } from '@provon/gateway/telemetry/spans';
import type { GatewayUsagePolicy } from '@provon/gateway/usage/limits';
import type { IngestJob } from '@provon/observability/ingest/queue';
import { coordinateSqliteClient } from './platform/libsql/client.js';
import { applyGatewayDbMigrations } from './platform/libsql/migrations/gateway.js';
import { applyJobsDbMigrations } from './platform/libsql/migrations/jobs.js';
import { LibsqlGatewayUsageStateStore } from './platform/libsql/gateway/usage-state-store.js';
import { LibsqlIngestQueue } from './platform/libsql/queues/ingest.js';
import { LibsqlGatewayTelemetryQueue } from './platform/libsql/queues/gateway-telemetry.js';
import { LibsqlDiagnosticsQueue } from './platform/libsql/queues/diagnostics.js';
import { LibsqlTraceSummaryQueue } from './platform/libsql/queues/trace-summary.js';
import type { GatewayTelemetrySinkWrite } from '@provon/api/gateway/telemetry-sink';
import { type DiagnosticRunTask } from '@provon/api/diagnostics/tasks';
import { createStateBackends } from './state-backends.js';

const organizationId = 'org_1';
const projectId = 'project_1';

type TestDatabase = { openClient(): Promise<Client>; close(): Promise<void> };
const databases: TestDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.close()));
});

describe('Node server libSQL state backends', () => {
  it('writes each backend to the database that owns its data', async () => {
    const jobs = await jobsDatabase();
    const gateway = await gatewayDatabase();
    const jobsClient = await jobs.openClient();
    const gatewayClient = await gateway.openClient();
    const backends = createStateBackends({
      jobsClient,
      gatewayClient,
      ingestMaxPendingJobs: 10,
    });

    await backends.createIngestQueue().enqueue(createIngestJob('ing_layout'));
    await backends
      .createTraceSummaryMaterializationQueue()
      .requestTraceSummaryMaterialization(projectId, ['trace_layout']);
    const usageReserve = await backends.gatewayUsageRuntimeState.reserve({
      requestId: 'req_layout',
      policies: [createUsagePolicy({ id: 'gwpol_layout', limitValue: 10 })],
      estimates: { requests: 1 },
      provider: null,
      model: null,
      nowMs: 1_000,
    });
    expect(usageReserve.ok).toBe(true);

    await expect(rowCount(jobsClient, 'ingest_jobs')).resolves.toBe(1);
    await expect(rowCount(jobsClient, 'telemetry_summary_jobs')).resolves.toBe(1);
    await expect(rowCount(gatewayClient, 'gateway_usage_state')).resolves.toBe(1);
  });

  it('persists ingest jobs across independently constructed stores', async () => {
    const database = await jobsDatabase();
    const first = new LibsqlIngestQueue({
      client: await database.openClient(),
      now: () => 1_000,
    });
    await first.enqueue(createIngestJob('ing_1'));

    const restarted = new LibsqlIngestQueue({ client: await database.openClient() });
    const claims = await restarted.claim({ max: 10, lockMs: 30_000, nowMs: 1_001 });

    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ id: 'ing_1', attempts: 1 });
    await restarted.ack(claims[0]!);
    await expect(restarted.claim({ max: 10, lockMs: 30_000, nowMs: 1_002 })).resolves.toEqual([]);
  });

  it('claims one job exactly once across concurrent queue instances', async () => {
    const database = await jobsDatabase();
    const queueA = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_a',
      now: () => 1_000,
    });
    const queueB = new LibsqlIngestQueue({
      client: await database.openClient(),
      workerId: 'worker_b',
      now: () => 1_000,
    });
    await queueA.enqueue(createIngestJob('ing_atomic_claim'));

    const [claimsA, claimsB] = await Promise.all([
      queueA.claim({ max: 1, lockMs: 1_000, nowMs: 1_000 }),
      queueB.claim({ max: 1, lockMs: 1_000, nowMs: 1_000 }),
    ]);

    expect([...claimsA, ...claimsB]).toHaveLength(1);
    expect([...claimsA, ...claimsB][0]).toMatchObject({ id: 'ing_atomic_claim', attempts: 1 });
  });

  it('coalesces summary materialization jobs by project and trace', async () => {
    const database = await jobsDatabase();
    const queue = new LibsqlTraceSummaryQueue({
      client: await database.openClient(),
      now: () => 2_000,
    });

    await queue.requestTraceSummaryMaterialization(projectId, ['trace_1', 'trace_1', 'trace_2']);
    const jobs = await queue.claim({ max: 10, lockMs: 30_000, nowMs: 2_000 });

    expect(jobs.flatMap((job) => job.traceIds).sort()).toEqual(['trace_1', 'trace_2']);
    await queue.ack(jobs);
    await expect(queue.claim({ max: 10, lockMs: 30_000, nowMs: 2_001 })).resolves.toEqual([]);
  });

  it('settles a whole summary batch without a round trip per job', async () => {
    const database = await jobsDatabase();
    const client = await database.openClient();
    const queue = new LibsqlTraceSummaryQueue({ client, now: () => 2_000 });
    const traceIds = Array.from({ length: 200 }, (_, index) => `trace_${index}`);
    await queue.requestTraceSummaryMaterialization(projectId, traceIds);

    const jobs = await queue.claim({ max: 200, lockMs: 30_000, nowMs: 2_000 });
    expect(jobs).toHaveLength(200);
    await queue.ack(jobs);

    await expect(rowCount(client, 'telemetry_summary_jobs')).resolves.toBe(0);
    await expect(queue.claim({ max: 200, lockMs: 30_000, nowMs: 2_001 })).resolves.toEqual([]);
  });

  it('retries a nacked batch and dead-letters it once attempts run out', async () => {
    const database = await jobsDatabase();
    const client = await database.openClient();
    const queue = new LibsqlTraceSummaryQueue({
      client,
      maxAttempts: 1,
      retryBaseMs: 1,
      now: () => 3_000,
    });
    await queue.requestTraceSummaryMaterialization(projectId, ['trace_a', 'trace_b']);

    const jobs = await queue.claim({ max: 2, lockMs: 30_000, nowMs: 3_000 });
    await queue.nack(jobs, { error: 'materialization failed', nowMs: 3_000 });

    // Attempts are exhausted, so both rows are dead-lettered rather than requeued.
    await expect(queue.claim({ max: 2, lockMs: 30_000, nowMs: 9_000 })).resolves.toEqual([]);
    await expect(rowCount(client, 'telemetry_summary_jobs')).resolves.toBe(2);
  });

  it('claims summary work exactly once across concurrent queue instances', async () => {
    const database = await jobsDatabase();
    const queueA = new LibsqlTraceSummaryQueue({
      client: await database.openClient(),
      workerId: 'summary_a',
      now: () => 2_000,
    });
    const queueB = new LibsqlTraceSummaryQueue({
      client: await database.openClient(),
      workerId: 'summary_b',
      now: () => 2_000,
    });
    await queueA.requestTraceSummaryMaterialization(projectId, ['trace_atomic']);

    const [claimsA, claimsB] = await Promise.all([
      queueA.claim({ max: 1, lockMs: 1_000, nowMs: 2_000 }),
      queueB.claim({ max: 1, lockMs: 1_000, nowMs: 2_000 }),
    ]);

    expect([...claimsA, ...claimsB]).toHaveLength(1);
    expect([...claimsA, ...claimsB][0]?.traceIds).toEqual(['trace_atomic']);
  });

  it('claims gateway telemetry exactly once across concurrent queue instances', async () => {
    const database = await jobsDatabase();
    const queueA = new LibsqlGatewayTelemetryQueue({
      client: await database.openClient(),
      workerId: 'gateway_a',
      now: () => 3_000,
    });
    const queueB = new LibsqlGatewayTelemetryQueue({
      client: await database.openClient(),
      workerId: 'gateway_b',
      now: () => 3_000,
    });
    await queueA.write(createGatewayTelemetryWrite());

    const [claimsA, claimsB] = await Promise.all([
      queueA.claim({ max: 1, lockMs: 1_000, nowMs: 3_000 }),
      queueB.claim({ max: 1, lockMs: 1_000, nowMs: 3_000 }),
    ]);

    expect([...claimsA, ...claimsB]).toHaveLength(1);
    expect([...claimsA, ...claimsB][0]).toMatchObject({ organizationId, attempts: 1 });
  });

  it('preserves materialized guardrail telemetry across the JSON queue for the span worker', async () => {
    const database = await jobsDatabase();
    const queue = new LibsqlGatewayTelemetryQueue({
      client: await database.openClient(),
      now: () => 3_000,
    });
    const write = createGatewayTelemetryWrite();
    write.telemetry.request.telemetryContribution = {
      attributes: {
        'provon.guard.mode': 'enforce',
        'provon.guard.action': 'block',
      },
      events: [
        {
          name: 'provon.guard.match',
          time_ms: 3_010,
          attributes: { 'provon.guard.category': 'pii' },
        },
      ],
    };
    await queue.write(write);

    const [claim] = await queue.claim({ max: 1, lockMs: 1_000, nowMs: 3_001 });
    expect(claim?.telemetry.request.telemetryContribution).toEqual(
      write.telemetry.request.telemetryContribution,
    );

    // The background worker rebuilds spans from the revived payload; the
    // guardrail projection must survive the JSON boundary.
    const [serverSpan] = gatewayTraceSpanInputs(claim!.telemetry, claim!.attemptSpans);
    expect(serverSpan?.attributes).toMatchObject({
      'provon.guard.mode': 'enforce',
      'provon.guard.action': 'block',
    });
    expect(serverSpan?.events).toMatchObject([{ name: 'provon.guard.match' }]);
  });

  it('claims conversation analysis exactly once across concurrent queue instances', async () => {
    const database = await jobsDatabase();
    const queueA = new LibsqlDiagnosticsQueue({
      client: await database.openClient(),
      now: () => 4_000,
    });
    const queueB = new LibsqlDiagnosticsQueue({
      client: await database.openClient(),
      now: () => 4_000,
    });
    await queueA.dispatch(createDiagnosticTask());

    const [claimsA, claimsB] = await Promise.all([
      queueA.claim({ max: 1, lockMs: 1_000, nowMs: 4_000 }),
      queueB.claim({ max: 1, lockMs: 1_000, nowMs: 4_000 }),
    ]);

    expect([...claimsA, ...claimsB]).toHaveLength(1);
    expect([...claimsA, ...claimsB][0]?.job).toMatchObject({ id: 'analysis_atomic' });
  });

  it('persists gateway usage windows and reservations across stores', async () => {
    const database = await gatewayDatabase();
    const policy = createUsagePolicy({ id: 'gwpol_restart', limitValue: 2 });
    const store = new LibsqlGatewayUsageStateStore(await database.openClient());
    const firstReserve = await store.reserve({
      requestId: 'req_1',
      policies: [policy],
      estimates: { requests: 1 },
      provider: null,
      model: null,
      nowMs: 1_000,
    });
    if (!firstReserve.ok) throw new Error('expected first reservation to succeed');

    const restarted = new LibsqlGatewayUsageStateStore(await database.openClient());
    await expect(
      restarted.listPolicyUsage({ policies: [policy], nowMs: 1_001 }),
    ).resolves.toMatchObject([
      { policyId: policy.id, usedValue: 0, reservedValue: 1, requestCount: 1, availableValue: 1 },
    ]);
    await restarted.settle({
      reservations: firstReserve.reservations,
      actuals: { requests: 1 },
      status: 200,
      nowMs: 1_002,
    });
    await expect(
      restarted.listPolicyUsage({ policies: [policy], nowMs: 1_003 }),
    ).resolves.toMatchObject([
      { policyId: policy.id, usedValue: 1, reservedValue: 0, requestCount: 1, availableValue: 1 },
    ]);
  });

  it('serializes concurrent usage reservations across store instances', async () => {
    const database = await gatewayDatabase();
    const policy = createUsagePolicy({ id: 'gwpol_concurrent', limitValue: 1 });
    const first = new LibsqlGatewayUsageStateStore(await database.openClient());
    const second = new LibsqlGatewayUsageStateStore(await database.openClient());
    const input = {
      policies: [policy],
      estimates: { requests: 1 },
      provider: null,
      model: null,
      nowMs: 1_000,
    };

    const results = await Promise.all([
      first.reserve({ ...input, requestId: 'req_a' }),
      second.reserve({ ...input, requestId: 'req_b' }),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(1);
  });
});

async function createTestDatabase(
  name: string,
  migrate: (client: Client) => Promise<void>,
): Promise<TestDatabase> {
  const directory = await mkdtemp(join(tmpdir(), `provon-${name}-`));
  const url = `file:${join(directory, `${name}.db`)}`;
  const clients: Client[] = [];
  return {
    async openClient() {
      const client = await coordinateSqliteClient(createClient({ url }));
      await migrate(client);
      clients.push(client);
      return client;
    },
    async close() {
      for (const client of clients.splice(0)) client.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function jobsDatabase(): Promise<TestDatabase> {
  const database = await createTestDatabase('jobs', applyJobsDbMigrations);
  databases.push(database);
  return database;
}

async function gatewayDatabase(): Promise<TestDatabase> {
  const database = await createTestDatabase('gateway', applyGatewayDbMigrations);
  databases.push(database);
  return database;
}

async function rowCount(client: Client, table: string): Promise<number> {
  const result = await client.execute(`SELECT count(*) AS rows FROM ${table}`);
  return Number(result.rows[0]?.rows ?? 0);
}

function createDiagnosticTask(): DiagnosticRunTask {
  return {
    kind: 'diagnostic.rule',

    id: 'analysis_atomic',
    scopeKey: 'analysis_scope',
    revision: 'revision_1',
    projectId,
    ruleIds: ['rule_1'],
    conversationId: 'conversation_1',
    traceIds: ['trace_1'],
    evidenceSnapshotRef: 'snapshot_1',
    evidenceSnapshotRevision: 'revision_1',
    activityWatermark: 4_000,
    origin: 'automatic',
    availableAt: 4_000,
    createdAt: 4_000,
  };
}

function createGatewayTelemetryWrite(): GatewayTelemetrySinkWrite {
  return {
    origin: 'gateway',
    organizationId,
    telemetry: {
      request: {
        id: 'req_gateway_atomic',
        traceId: 'req_gateway_atomic',
        project: projectId,
        actorType: 'api_key',
        actorApiKeyId: 'key_1',
        provider: 'openai',
        upstreamProvider: 'openai',
        upstreamAuthType: 'byok',
        method: 'POST',
        path: '/chat/completions',
        upstreamUrl: 'https://api.openai.com/v1/chat/completions',
        requestModel: 'gpt-4o-mini',
        stream: false,
        bodySizeBytes: 2,
        decisionActions: [],
      },
      response: {
        status: 200,
        responseModel: 'gpt-4o-mini',
        bodySizeBytes: 2,
        durationMs: 10,
      },
      startedAtMs: 3_000,
      endedAtMs: 3_010,
      cost: {
        input_cost_usd: 0,
        output_cost_usd: 0,
        reasoning_output_cost_usd: null,
        cache_creation_input_cost_usd: null,
        cache_read_input_cost_usd: null,
        total_cost_usd: 0,
        cost_details: {},
        model_price_id: null,
        matched_model_name: null,
        pricing_tier_id: null,
        pricing_tier_name: null,
        pricing_source: 'unmatched',
      },
    },
    attemptSpans: [],
  };
}

function createIngestJob(id: string): IngestJob {
  return {
    id,
    organizationId,
    projectId,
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

function createUsagePolicy(input: { id: string; limitValue: number }): GatewayUsagePolicy {
  return {
    id: input.id,
    organizationId,
    projectId,
    apiKeyId: null,
    model: null,
    metric: 'requests',
    mode: 'rate_limit',
    limitValue: input.limitValue,
    windowPolicy: 'minute',
    customWindowSeconds: null,
    timezone: 'UTC',
    enabled: true,
    createdAt: 1_000,
    updatedAt: 1_000,
    deletedAt: null,
  };
}
