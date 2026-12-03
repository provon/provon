import { describe, expect, it } from 'vitest';
import { stableBlobFingerprint } from '@provon/observability/blob-fingerprint';
import { fingerprintGatewayTelemetryStagedPayload } from '@provon/gateway/telemetry/queue-ids';
import type { IngestJob } from '@provon/observability/ingest/queue';
import type { GatewayTelemetryQueueMessage } from '@provon/gateway/telemetry/queue';
import {
  MAX_REPLAY_ENQUEUES,
  planReplay,
  runReplay,
  type ExhaustionReplayBlobReader,
  type ExhaustionReplayQueueSink,
  type ExhaustionReplayRecord,
  type ExhaustionReplayRecordStore,
  type ReplayManifestEntry,
  type ReplaySummaryMessage,
} from './replay-core.js';

function ingestRecord(overrides: Partial<ExhaustionReplayRecord> = {}): ExhaustionReplayRecord {
  const bytes = new TextEncoder().encode('{"resourceSpans":[]}');
  return {
    kind: 'queue.exhaustion.manifest',
    role: 'ingest',
    messageId: 'ingest-msg-1',
    error: 'store unavailable',
    attempts: 5,
    maxAttempts: 5,
    deadLetteredAtMs: 1_000,
    blob: {
      key: 'queue-exhaustion/blobs/ingest/2026/10/31/ingest-msg-1.bin',
      sizeBytes: bytes.byteLength,
      payloadContentHash: stableBlobFingerprint(bytes),
    },
    replay: { enqueues: 0 },
    source: {
      id: 'job-1',
      organizationId: 'org-1',
      projectId: 'proj-1',
      signal: 'traces',
      payloadFormat: 'otlp_http_json_v1',
      contentType: 'application/json',
      blobKey: 'otlp-staging/projects/proj-1/job-1.json',
      payloadContentHash: stableBlobFingerprint(bytes),
      idempotencyKey: 'idem-1',
      sizeBytes: bytes.byteLength,
      createdAtMs: 500,
    },
    ...overrides,
  };
}

function gatewayRecord(overrides: Partial<ExhaustionReplayRecord> = {}): ExhaustionReplayRecord {
  const bytes = new TextEncoder().encode('{"spans":[]}');
  return {
    kind: 'queue.exhaustion.manifest',
    role: 'gateway-telemetry',
    messageId: 'gw-msg-1',
    error: 'writer rejected',
    attempts: 5,
    maxAttempts: 5,
    deadLetteredAtMs: 2_000,
    blob: {
      key: 'queue-exhaustion/blobs/gateway-telemetry/2026/10/31/gw-msg-1.bin',
      sizeBytes: bytes.byteLength,
      payloadContentHash: fingerprintGatewayTelemetryStagedPayload(bytes),
    },
    replay: { enqueues: 0 },
    source: {
      kind: 'gateway.telemetry.write',
      schemaVersion: 2,
      origin: 'gateway',
      organizationId: 'org-1',
      projectId: 'proj-1',
      traceId: 'trace-1',
      startedAtMs: 100,
      endedAtMs: 200,
      staging: {
        blobKey: 'gateway-telemetry-staging/projects/proj-1/gw-msg-1.bin',
        sizeBytes: bytes.byteLength,
        payloadContentHash: fingerprintGatewayTelemetryStagedPayload(bytes),
      },
      createdAtMs: 150,
    },
    ...overrides,
  };
}

function summaryRecord(overrides: Partial<ExhaustionReplayRecord> = {}): ExhaustionReplayRecord {
  return {
    kind: 'queue.exhaustion.manifest',
    role: 'telemetry-summary',
    messageId: 'summary-msg-1',
    error: 'projection unavailable',
    attempts: 5,
    maxAttempts: 5,
    deadLetteredAtMs: 3_000,
    replay: { enqueues: 0 },
    source: {
      kind: 'telemetry.summary_materialization.dead_letter',
      projectId: 'proj-1',
      traceIds: ['trace-1'],
      eventDate: '2026-10-31',
      createdAtMs: 100,
    },
    ...overrides,
  };
}

class FakeStore implements ExhaustionReplayRecordStore {
  readonly entries: ReplayManifestEntry[];
  readonly updates: Array<{ key: string; enqueues: number }> = [];

  constructor(records: ExhaustionReplayRecord[]) {
    this.entries = records.map((record, index) => ({
      manifestKey: `manifests/${record.role}/2026/10/31/${index}.json`,
      record,
    }));
  }

  async list(): Promise<ReplayManifestEntry[]> {
    return this.entries;
  }

  async update(_key: string, record: ExhaustionReplayRecord): Promise<void> {
    this.updates.push({ key: record.messageId, enqueues: record.replay.enqueues });
    const index = this.entries.findIndex((item) => item.record.messageId === record.messageId);
    if (index >= 0) {
      this.entries[index] = { manifestKey: this.entries[index]!.manifestKey, record };
    }
  }
}

class FakeBlobs implements ExhaustionReplayBlobReader {
  readonly bodies = new Map<string, Uint8Array>();

  async read(key: string): Promise<Uint8Array | null> {
    return this.bodies.get(key) ?? null;
  }
}

class FakeSink implements ExhaustionReplayQueueSink {
  readonly ingestJobs: IngestJob[] = [];
  readonly gatewayMessages: GatewayTelemetryQueueMessage[] = [];
  readonly summaryMessages: ReplaySummaryMessage[] = [];

  async sendIngest(job: IngestJob): Promise<void> {
    this.ingestJobs.push(job);
  }

  async sendGateway(message: GatewayTelemetryQueueMessage): Promise<void> {
    this.gatewayMessages.push(message);
  }

  async sendSummary(message: ReplaySummaryMessage): Promise<void> {
    this.summaryMessages.push(message);
  }
}

function seedBlobs(store: FakeStore, blobs: FakeBlobs): void {
  for (const entry of store.entries) {
    if (!entry.record.blob) continue;
    blobs.bodies.set(
      entry.record.blob.key,
      new TextEncoder().encode(
        entry.record.role === 'ingest' ? '{"resourceSpans":[]}' : '{"spans":[]}',
      ),
    );
  }
}

describe('queue exhaustion replay core', () => {
  it('previews without sending when apply is disabled', async () => {
    const store = new FakeStore([ingestRecord()]);
    const blobs = new FakeBlobs();
    seedBlobs(store, blobs);
    const sink = new FakeSink();

    const summary = await runReplay(store, blobs, sink, { now: () => 9_000 });

    expect(summary.applied).toBe(false);
    expect(summary.planned).toBe(1);
    expect(summary.sent).toBe(0);
    expect(sink.ingestJobs).toEqual([]);
    expect(store.updates).toEqual([]);
  });

  it('sends a validated ingest record once and records the replay attempt', async () => {
    const store = new FakeStore([ingestRecord()]);
    const blobs = new FakeBlobs();
    seedBlobs(store, blobs);
    const sink = new FakeSink();

    const summary = await runReplay(store, blobs, sink, { apply: true, now: () => 9_000 });

    expect(summary.sent).toBe(1);
    expect(sink.ingestJobs).toHaveLength(1);
    expect(sink.ingestJobs[0]?.idempotencyKey).toBe('idem-1');
    expect(store.updates).toEqual([{ key: 'ingest-msg-1', enqueues: 1 }]);
    expect(store.entries[0]?.record.replay.lastReplayedAtMs).toBe(9_000);
    expect(store.entries[0]?.record.replay.confirmedClearedAtMs).toBeUndefined();
  });

  it('sends a validated gateway telemetry record through the gateway sink', async () => {
    const store = new FakeStore([gatewayRecord()]);
    const blobs = new FakeBlobs();
    seedBlobs(store, blobs);
    const sink = new FakeSink();

    const summary = await runReplay(store, blobs, sink, { apply: true });

    expect(summary.sent).toBe(1);
    expect(sink.gatewayMessages.map((message) => message.traceId)).toEqual(['trace-1']);
  });

  it('skips poison records past the replay cap without sending', async () => {
    const record = ingestRecord({ replay: { enqueues: MAX_REPLAY_ENQUEUES } });
    const store = new FakeStore([record]);
    const blobs = new FakeBlobs();
    seedBlobs(store, blobs);
    const sink = new FakeSink();

    const summary = await runReplay(store, blobs, sink, { apply: true });

    expect(summary.skippedPoison).toBe(1);
    expect(summary.sent).toBe(0);
    expect(sink.ingestJobs).toEqual([]);
  });

  it('allows a forced poison replay but keeps the recorded attempt count rising', async () => {
    const record = ingestRecord({ replay: { enqueues: MAX_REPLAY_ENQUEUES } });
    const store = new FakeStore([record]);
    const blobs = new FakeBlobs();
    seedBlobs(store, blobs);
    const sink = new FakeSink();

    const summary = await runReplay(store, blobs, sink, { apply: true, force: true });

    expect(summary.sent).toBe(1);
    expect(store.updates[0]?.enqueues).toBe(MAX_REPLAY_ENQUEUES + 1);
  });

  it('rejects a record whose preserved blob hash no longer matches', async () => {
    const store = new FakeStore([ingestRecord()]);
    const blobs = new FakeBlobs();
    blobs.bodies.set(store.entries[0]!.record.blob!.key, new TextEncoder().encode('tampered'));
    const sink = new FakeSink();

    const summary = await runReplay(store, blobs, sink, { apply: true });

    expect(summary.invalid).toBe(1);
    expect(summary.sent).toBe(0);
    expect(sink.ingestJobs).toEqual([]);
  });

  it('rejects a record whose blob is missing entirely', async () => {
    const store = new FakeStore([ingestRecord()]);
    const blobs = new FakeBlobs();
    const sink = new FakeSink();

    const plans = await planReplay(store.entries, blobs, {});

    expect(plans[0]?.decision.action).toBe('invalid');
    expect(plans[0]?.decision.reason).toContain('blob missing');
    expect(sink.ingestJobs).toEqual([]);
  });

  it('replays a summary materialization record without a preserved blob', async () => {
    const store = new FakeStore([summaryRecord()]);
    const blobs = new FakeBlobs();
    const sink = new FakeSink();

    const summary = await runReplay(store, blobs, sink, { apply: true });

    expect(summary.sent).toBe(1);
    expect(sink.summaryMessages).toEqual([
      expect.objectContaining({
        kind: 'telemetry.summary_materialization',
        projectId: 'proj-1',
        traceIds: ['trace-1'],
      }),
    ]);
  });

  it('never auto-enqueues quarantined invalid ingest records', async () => {
    const record = ingestRecord({
      role: 'invalid-ingest',
      classification: 'invalid_rejected',
      messageId: 'invalid-msg-1',
    });
    const store = new FakeStore([record]);
    const blobs = new FakeBlobs();
    seedBlobs(store, blobs);
    const sink = new FakeSink();

    const plans = await planReplay(store.entries, blobs, {});

    expect(plans[0]?.decision.action).toBe('invalid');
    await runReplay(store, blobs, sink, { apply: true });
    expect(sink.ingestJobs).toEqual([]);
  });

  it('merges duplicate copies of one message id for the poison guard', async () => {
    const first = ingestRecord({ replay: { enqueues: 2 }, messageId: 'shared-msg' });
    const second = ingestRecord({ replay: { enqueues: 2 }, messageId: 'shared-msg' });
    const store = new FakeStore([first, second]);
    const blobs = new FakeBlobs();
    seedBlobs(store, blobs);
    const sink = new FakeSink();

    const summary = await runReplay(store, blobs, sink, { apply: true });

    expect(summary.planned).toBe(1);
    expect(summary.skippedPoison).toBe(1);
    expect(summary.sent).toBe(0);
  });

  it('records a send succeeded but state update failed as reconciliation debt', async () => {
    const store = new FakeStore([ingestRecord()]);
    const blobs = new FakeBlobs();
    seedBlobs(store, blobs);
    const sink = new FakeSink();
    store.update = async () => {
      throw new Error('manifest write failed');
    };

    const summary = await runReplay(store, blobs, sink, { apply: true });

    expect(summary.sent).toBe(1);
    expect(summary.stateUpdateFailures).toBe(1);
    expect(sink.ingestJobs).toHaveLength(1);
  });
});
