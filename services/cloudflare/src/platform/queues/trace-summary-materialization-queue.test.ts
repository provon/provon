import { describe, expect, it, vi } from 'vitest';
import {
  CloudflareTraceSummaryMaterializationQueue,
  type CloudflareSummaryExhaustionSink,
  type CloudflareTraceSummaryMaterializationDeadLetterRecord,
  type CloudflareTraceSummaryMaterializationMessage,
} from './trace-summary-materialization-queue.js';
import type { CloudflareMessageBatch, CloudflareQueueBinding } from './queue-message.js';

const TEST_PROJECT_ID = 'protest';

describe('CloudflareTraceSummaryMaterializationQueue', () => {
  it('batches summary materialization messages by event date with at most 100 trace ids', async () => {
    const send = vi.fn(async (_message: CloudflareTraceSummaryMaterializationMessage) => undefined);
    const binding = { send };
    const queue = new CloudflareTraceSummaryMaterializationQueue({ binding });
    const targets = Array.from({ length: 201 }, (_, index) => ({
      traceId: `trace_${index}`,
      eventDate: index === 200 ? '2026-07-15' : '2026-07-16',
    }));

    await queue.requestTraceSummaryMaterialization(TEST_PROJECT_ID, targets);

    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      expect.objectContaining({
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        eventDate: '2026-07-16',
        traceIds: targets.slice(0, 100).map(({ traceId }) => traceId),
      }),
      expect.objectContaining({
        eventDate: '2026-07-16',
        traceIds: targets.slice(100, 200).map(({ traceId }) => traceId),
      }),
      expect.objectContaining({
        eventDate: '2026-07-15',
        traceIds: targets.slice(200).map(({ traceId }) => traceId),
      }),
    ]);
  });

  it('retries summary materialization failures with backoff', async () => {
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: queueBinding<CloudflareTraceSummaryMaterializationMessage>(),
      retryBaseSeconds: 30,
      retryMaxSeconds: 300,
    });
    const message = {
      id: 'msg_summary_1',
      body: {
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_1'],
        eventDate: '2026-07-16',
        createdAtMs: 1,
      } satisfies CloudflareTraceSummaryMaterializationMessage,
      attempts: 3,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>);
    const [job] = await consumer.claim({ max: 1, lockMs: 1_000 });

    expect(job).toMatchObject({
      traceIds: ['trace_1'],
      eventDate: '2026-07-16',
    });
    await consumer.nack([job!], { error: 'summary not visible yet' });

    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 120 });
  });

  it('defaults to a short visibility grace period and second-scale retries', async () => {
    const send = vi.fn(async () => undefined);
    const queue = new CloudflareTraceSummaryMaterializationQueue({ binding: { send } });
    await queue.requestTraceSummaryMaterialization(TEST_PROJECT_ID, [
      { traceId: 'trace_1', eventDate: '2026-07-16' },
    ]);

    expect(send).toHaveBeenCalledWith(expect.objectContaining({ projectId: TEST_PROJECT_ID }), {
      delaySeconds: 2,
    });

    const message = {
      id: 'msg_summary_defaults',
      body: {
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_1'],
        eventDate: '2026-07-16',
        createdAtMs: 1,
      } satisfies CloudflareTraceSummaryMaterializationMessage,
      attempts: 3,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({ messages: [message] });
    const [job] = await consumer.claim({ max: 1, lockMs: 1_000 });
    await consumer.nack([job!], { error: 'summary not visible yet' });

    // 5s base at the third attempt: 5 * 2^2, far below the 30s baseline.
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 20 });
  });

  it('persists exhausted jobs to the summary DLQ binding before acknowledging them', async () => {
    const deadLetterBinding = queueBinding<CloudflareTraceSummaryMaterializationDeadLetterRecord>();
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: queueBinding<CloudflareTraceSummaryMaterializationMessage>(),
      deadLetterBinding,
      maxAttempts: 2,
    });
    const message = {
      id: 'msg_summary_exhausted',
      body: {
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_1'],
        eventDate: '2026-07-16',
        createdAtMs: 42,
      } satisfies CloudflareTraceSummaryMaterializationMessage,
      attempts: 2,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>);
    const [job] = await consumer.claim({ max: 1, lockMs: 1_000 });

    await consumer.nack([job!], { error: 'projection unavailable', nowMs: 123 });

    expect(deadLetterBinding.send).toHaveBeenCalledWith({
      kind: 'telemetry.summary_materialization.dead_letter',
      projectId: TEST_PROJECT_ID,
      sourceMessageId: 'msg_summary_exhausted',
      traceIds: ['trace_1'],
      eventDate: '2026-07-16',
      createdAtMs: 42,
      attempts: 2,
      maxAttempts: 2,
      error: 'projection unavailable',
      deadLetteredAtMs: 123,
    });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it('persists exhausted summary jobs through the durable sink before acknowledging them', async () => {
    const sink: CloudflareSummaryExhaustionSink = {
      recordExhaustion: vi.fn(async () => undefined),
    };
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: queueBinding<CloudflareTraceSummaryMaterializationMessage>(),
      exhaustionSink: sink,
      maxAttempts: 2,
    });
    const message = {
      id: 'msg_summary_sink_exhausted',
      body: {
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_1'],
        eventDate: '2026-07-16',
        createdAtMs: 46,
      } satisfies CloudflareTraceSummaryMaterializationMessage,
      attempts: 2,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>);
    const [job] = await consumer.claim({ max: 1, lockMs: 1_000 });

    await consumer.nack([job!], { error: 'projection unavailable', nowMs: 124 });

    expect(sink.recordExhaustion).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'telemetry.summary_materialization.dead_letter',
        sourceMessageId: 'msg_summary_sink_exhausted',
        attempts: 2,
      }),
    );
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it('does not acknowledge a terminal message when the durable sink rejects it', async () => {
    const sink: CloudflareSummaryExhaustionSink = {
      recordExhaustion: vi.fn(async () => {
        throw new Error('R2 unavailable');
      }),
    };
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: queueBinding<CloudflareTraceSummaryMaterializationMessage>(),
      exhaustionSink: sink,
      maxAttempts: 2,
    });
    const message = {
      id: 'msg_summary_sink_failed',
      body: {
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_1'],
        createdAtMs: 47,
      } satisfies CloudflareTraceSummaryMaterializationMessage,
      attempts: 2,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>);
    const [job] = await consumer.claim({ max: 1, lockMs: 1_000 });

    await expect(
      consumer.nack([job!], { error: 'projection unavailable', nowMs: 125 }),
    ).rejects.toThrow('R2 unavailable');

    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it('keeps a previously acknowledged exhausted message and never acks the failing one', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('DLQ unavailable'));
    const deadLetterBinding = { send };
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: queueBinding<CloudflareTraceSummaryMaterializationMessage>(),
      deadLetterBinding,
      maxAttempts: 2,
    });
    const ackedMessage = {
      id: 'msg_summary_dlq_first_ok',
      body: {
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_2a'],
        createdAtMs: 43,
      } satisfies CloudflareTraceSummaryMaterializationMessage,
      attempts: 2,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const failedMessage = {
      id: 'msg_summary_dlq_second_failed',
      body: {
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_2b'],
        createdAtMs: 44,
      } satisfies CloudflareTraceSummaryMaterializationMessage,
      attempts: 2,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [ackedMessage, failedMessage],
    } satisfies CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>);
    const jobs = await consumer.claim({ max: 2, lockMs: 1_000 });

    await expect(
      consumer.nack(jobs, { error: 'projection unavailable', nowMs: 123 }),
    ).rejects.toThrow('DLQ unavailable');

    expect(ackedMessage.ack).toHaveBeenCalledOnce();
    expect(ackedMessage.retry).not.toHaveBeenCalled();
    expect(failedMessage.ack).not.toHaveBeenCalled();
    expect(failedMessage.retry).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('fails closed without acknowledging when no summary DLQ sink is configured', async () => {
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: queueBinding<CloudflareTraceSummaryMaterializationMessage>(),
      maxAttempts: 2,
    });
    const message = {
      id: 'msg_summary_no_dlq',
      body: {
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_3'],
        createdAtMs: 45,
      } satisfies CloudflareTraceSummaryMaterializationMessage,
      attempts: 2,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>);
    const [job] = await consumer.claim({ max: 1, lockMs: 1_000 });

    await expect(
      consumer.nack([job!], { error: 'projection unavailable', nowMs: 123 }),
    ).rejects.toThrow('without a dead-letter sink');

    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it('retries deferred summary jobs without consuming an attempt policy decision', async () => {
    const queue = new CloudflareTraceSummaryMaterializationQueue({
      binding: queueBinding<CloudflareTraceSummaryMaterializationMessage>(),
    });
    const message = {
      id: 'msg_summary_1',
      body: {
        kind: 'telemetry.summary_materialization',
        projectId: TEST_PROJECT_ID,
        traceIds: ['trace_1'],
        createdAtMs: 1,
      } satisfies CloudflareTraceSummaryMaterializationMessage,
      attempts: 1,
      ack: vi.fn(),
      retry: vi.fn(),
    };
    const consumer = queue.consumer({
      messages: [message],
    } satisfies CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>);
    const [job] = await consumer.claim({ max: 1, lockMs: 1_000 });

    await consumer.defer?.([job!]);

    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).toHaveBeenCalledOnce();
    expect(message.retry).toHaveBeenCalledWith();
  });
});

function queueBinding<T>(): CloudflareQueueBinding<T> {
  return {
    send: vi.fn(async () => undefined),
  };
}
