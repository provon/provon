import {
  IngestBackpressureError,
  type IngestAdmissionStateStore,
  type IngestDeadLetterJob,
  type IngestJob,
} from '@provon/observability/ingest/queue';
import { describe, expect, it, vi } from 'vitest';
import { CloudflareIngestQueue, type CloudflareIngestExhaustionSink } from './ingest-queue.js';
import type { CloudflareMessageBatch, CloudflareQueueBinding } from './queue-message.js';

const TEST_PROJECT_ID = 'protest';

describe('CloudflareIngestQueue', () => {
  it('uses admission state to reject and release producer backlog', async () => {
    const binding = queueBinding<IngestJob>();
    const admissionState = new InMemoryIngestAdmissionStateStore();
    const queue = new CloudflareIngestQueue({
      binding,
      admissionState,
      maxPendingJobs: 1,
    });
    const first = ingestJob('ingest_1');
    const second = ingestJob('ingest_2');

    await queue.enqueue(first);
    await expect(queue.enqueue(second)).rejects.toBeInstanceOf(IngestBackpressureError);
    await expect(
      queue.getBackpressure?.({ projectId: TEST_PROJECT_ID, signal: 'traces' }),
    ).resolves.toMatchObject({
      isBackpressured: true,
      pendingJobs: 1,
      maxPendingJobs: 1,
    });

    const message = {
      id: 'msg_1',
      body: first,
      attempts: 1,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<IngestJob>);
    const [claim] = await consumer.claim({ max: 1, lockMs: 1_000 });
    await consumer.ack(claim!);
    await queue.enqueue(second);

    expect(binding.send).toHaveBeenCalledTimes(2);
    expect(message.ack).toHaveBeenCalledOnce();
  });

  it('scopes admission pressure by OTLP signal', async () => {
    const binding = queueBinding<IngestJob>();
    const queue = new CloudflareIngestQueue({
      binding,
      admissionState: new InMemoryIngestAdmissionStateStore(),
      maxPendingJobs: 1,
    });

    await queue.enqueue(ingestJob('trace_1', 'traces'));
    await queue.enqueue(ingestJob('log_1', 'logs'));
    await expect(queue.enqueue(ingestJob('trace_2', 'traces'))).rejects.toBeInstanceOf(
      IngestBackpressureError,
    );

    await expect(
      queue.getBackpressure?.({ projectId: TEST_PROJECT_ID, signal: 'traces' }),
    ).resolves.toMatchObject({ isBackpressured: true, pendingJobs: 1 });
    await expect(
      queue.getBackpressure?.({ projectId: TEST_PROJECT_ID, signal: 'metrics' }),
    ).resolves.toMatchObject({ isBackpressured: false, pendingJobs: 0 });
    expect(binding.send).toHaveBeenCalledTimes(2);
  });

  it('batch-acks messages and releases admission state once', async () => {
    const admissionState = new InMemoryIngestAdmissionStateStore();
    const queue = new CloudflareIngestQueue({
      binding: queueBinding<IngestJob>(),
      admissionState,
    });
    const jobs = [ingestJob('ingest_1'), ingestJob('ingest_2')];
    for (const job of jobs) await queue.enqueue(job);
    const messages = jobs.map((body, index) => ({
      id: `msg_${index + 1}`,
      body,
      attempts: 1,
      ack: vi.fn(),
      retry: vi.fn(),
    }));
    const consumer = queue.consumer({
      messages,
    } satisfies CloudflareMessageBatch<IngestJob>);
    const claims = await consumer.claim({ max: 2, lockMs: 1_000 });

    await consumer.ackMany?.(claims);

    expect(messages.every((message) => message.ack.mock.calls.length === 1)).toBe(true);
    expect(admissionState.releaseManyCalls).toEqual([['ingest_1', 'ingest_2']]);
  });

  it('does not ack messages when admission release fails', async () => {
    const admissionState = new InMemoryIngestAdmissionStateStore();
    admissionState.releaseManyError = new Error('D1 unavailable');
    const queue = new CloudflareIngestQueue({
      binding: queueBinding<IngestJob>(),
      admissionState,
    });
    const message = {
      id: 'msg_1',
      body: ingestJob(),
      attempts: 1,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<IngestJob>);
    const claims = await consumer.claim({ max: 1, lockMs: 1_000 });

    await expect(consumer.ackMany?.(claims)).rejects.toThrow('D1 unavailable');
    expect(message.ack).not.toHaveBeenCalled();
  });

  it('sends explicit dead-letter jobs to the configured DLQ binding', async () => {
    const deadLetterBinding = queueBinding<IngestDeadLetterJob>();
    const queue = new CloudflareIngestQueue({
      binding: queueBinding<IngestJob>(),
      deadLetterBinding,
    });
    const job = deadLetterJob();

    await queue.deadLetter?.(job);

    expect(deadLetterBinding.send).toHaveBeenCalledWith(job);
  });

  it('moves exhausted consumer messages to the configured DLQ binding', async () => {
    const deadLetterBinding = queueBinding<IngestDeadLetterJob>();
    const queue = new CloudflareIngestQueue({
      binding: queueBinding<IngestJob>(),
      deadLetterBinding,
      maxAttempts: 2,
    });
    const message = {
      id: 'msg_1',
      body: ingestJob(),
      attempts: 2,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<IngestJob>);

    const [claim] = await consumer.claim({ max: 1, lockMs: 1_000 });
    await consumer.nack(claim!, { error: 'decode failed', nowMs: 123 });

    expect(deadLetterBinding.send).toHaveBeenCalledWith({
      ...message.body,
      error: 'decode failed',
      attempts: 2,
      deadLetteredAtMs: 123,
    });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it('persists exhausted jobs through the manifest sink before acking', async () => {
    const sink: CloudflareIngestExhaustionSink = { recordExhaustion: vi.fn(async () => undefined) };
    const queue = new CloudflareIngestQueue({
      binding: queueBinding<IngestJob>(),
      exhaustionSink: sink,
      maxAttempts: 2,
    });
    const message = {
      id: 'msg_1',
      body: ingestJob(),
      attempts: 2,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<IngestJob>);

    expect(queue.retainsTerminalStagedPayload).toBe(true);
    const [claim] = await consumer.claim({ max: 1, lockMs: 1_000 });
    await consumer.nack(claim!, { error: 'decode failed', nowMs: 123 });

    expect(sink.recordExhaustion).toHaveBeenCalledWith(
      {
        ...message.body,
        error: 'decode failed',
        attempts: 2,
        deadLetteredAtMs: 123,
      },
      { maxAttempts: 2, messageId: 'msg_1' },
    );
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it('does not release admissions or ack when the exhaustion sink fails', async () => {
    const admissionState = new InMemoryIngestAdmissionStateStore();
    const sink: CloudflareIngestExhaustionSink = {
      recordExhaustion: vi.fn(async () => {
        throw new Error('R2 unavailable');
      }),
    };
    const queue = new CloudflareIngestQueue({
      binding: queueBinding<IngestJob>(),
      admissionState,
      exhaustionSink: sink,
      maxAttempts: 2,
    });
    const message = {
      id: 'msg_1',
      body: ingestJob(),
      attempts: 2,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<IngestJob>);

    const [claim] = await consumer.claim({ max: 1, lockMs: 1_000 });
    await expect(consumer.nack(claim!, { error: 'decode failed' })).rejects.toThrow(
      'R2 unavailable',
    );

    expect(admissionState.releaseManyCalls).toEqual([]);
    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it('rejects terminal nack without any sink so the message stays redeliverable', async () => {
    const queue = new CloudflareIngestQueue({
      binding: queueBinding<IngestJob>(),
      maxAttempts: 2,
    });
    const message = {
      id: 'msg_1',
      body: ingestJob(),
      attempts: 2,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<IngestJob>);

    const [claim] = await consumer.claim({ max: 1, lockMs: 1_000 });
    await expect(consumer.nack(claim!, { error: 'decode failed' })).rejects.toThrow(
      'ingest job exhausted without a terminal sink',
    );

    expect(queue.retainsTerminalStagedPayload).toBe(false);
    expect(message.ack).not.toHaveBeenCalled();
  });
});
function queueBinding<T>(): CloudflareQueueBinding<T> {
  return {
    send: vi.fn(async () => undefined),
  };
}

class InMemoryIngestAdmissionStateStore implements IngestAdmissionStateStore {
  private readonly jobs = new Map<string, IngestJob>();
  readonly releaseManyCalls: string[][] = [];
  releaseManyError: unknown;

  async getPendingJobs(input: Parameters<IngestAdmissionStateStore['getPendingJobs']>[0]) {
    return this.count(input.signal);
  }

  async reserve(input: Parameters<IngestAdmissionStateStore['reserve']>[0]) {
    const pendingJobs = this.count(input.job.signal);
    const isBackpressured = pendingJobs >= input.maxPendingJobs;
    if (!isBackpressured) this.jobs.set(input.job.id, input.job);
    return {
      isBackpressured,
      pendingJobs: this.count(input.job.signal),
      maxPendingJobs: input.maxPendingJobs,
      ...(isBackpressured ? { reason: 'full', retryAfterMs: 1_000 } : {}),
    };
  }

  async release(input: Parameters<IngestAdmissionStateStore['release']>[0]): Promise<void> {
    this.jobs.delete(input.job.id);
  }

  async releaseMany(
    input: Parameters<NonNullable<IngestAdmissionStateStore['releaseMany']>>[0],
  ): Promise<void> {
    if (this.releaseManyError) throw this.releaseManyError;
    this.releaseManyCalls.push(input.jobs.map((job) => job.id));
    for (const job of input.jobs) this.jobs.delete(job.id);
  }

  private count(signal: IngestJob['signal']): number {
    return [...this.jobs.values()].filter((job) => job.signal === signal).length;
  }
}

function ingestJob(id = 'ingest_1', signal: IngestJob['signal'] = 'traces'): IngestJob {
  return {
    id,
    projectId: TEST_PROJECT_ID,
    signal,
    payloadFormat: 'otlp_http_json_v1',
    contentType: 'application/json',
    blobKey: 'otel/ingest_1.json',
    payloadContentHash: 'sha256',
    idempotencyKey: 'idem_1',
    sizeBytes: 2,
    createdAtMs: 1,
  };
}

function deadLetterJob(): IngestDeadLetterJob {
  return {
    ...ingestJob(),
    error: 'failed',
    attempts: 5,
    deadLetteredAtMs: 99,
  };
}
