import { describe, expect, it, vi } from 'vitest';
import type { GatewayTelemetryQueueMessage } from '@provon/gateway/telemetry/queue';
import {
  CloudflareGatewayTelemetryQueueConsumer,
  type GatewayTelemetryExhaustionSink,
} from './gateway-telemetry-queue.js';

function message(overrides: Partial<GatewayTelemetryQueueMessage> = {}) {
  return {
    id: crypto.randomUUID(),
    timestamp: new Date(0),
    body: {
      kind: 'gateway.telemetry.write',
      schemaVersion: 2,
      origin: 'gateway',
      organizationId: 'org-1',
      projectId: 'proj-1',
      traceId: 'trace-1',
      startedAtMs: 1,
      endedAtMs: 2,
      staging: {
        blobKey: 'gateway-telemetry-staging/projects/proj-1/blob.bin',
        sizeBytes: 4,
        payloadContentHash: 'hash',
      },
      createdAtMs: 1,
      ...overrides,
    } satisfies GatewayTelemetryQueueMessage,
    attempts: 1,
    ack: vi.fn(),
    retry: vi.fn(),
  };
}

function batch(messages: ReturnType<typeof message>[]) {
  return { queue: 'provon-gateway-telemetry', messages };
}

describe('CloudflareGatewayTelemetryQueueConsumer', () => {
  it('acks successfully processed telemetry messages', async () => {
    const msg = message();
    const process = vi.fn(async () => undefined);
    const consumer = new CloudflareGatewayTelemetryQueueConsumer(batch([msg]));

    await consumer.consume(process);

    expect(process).toHaveBeenCalledWith(msg.body);
    expect(msg.ack).toHaveBeenCalledOnce();
    expect(msg.retry).not.toHaveBeenCalled();
  });

  it('retries failures below the application attempt cap', async () => {
    const msg = message();
    msg.attempts = 2;
    const consumer = new CloudflareGatewayTelemetryQueueConsumer(batch([msg]));

    await consumer.consume(async () => {
      throw new Error('writer unavailable');
    });

    expect(msg.retry).toHaveBeenCalledOnce();
    expect(msg.ack).not.toHaveBeenCalled();
  });

  it('records exhaustion through the sink and acks the terminal message', async () => {
    const msg = message();
    msg.attempts = 5;
    const sink: GatewayTelemetryExhaustionSink = { recordExhaustion: vi.fn(async () => undefined) };
    const consumer = new CloudflareGatewayTelemetryQueueConsumer(batch([msg]), { sink });

    await consumer.consume(async () => {
      throw new Error('writer unavailable');
    });

    expect(sink.recordExhaustion).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: msg.id,
        error: 'writer unavailable',
        attempts: 5,
        maxAttempts: 5,
        original: msg.body,
      }),
    );
    expect(msg.ack).toHaveBeenCalledOnce();
    expect(msg.retry).not.toHaveBeenCalled();
  });

  it('isolates a failing terminal sink message from its successfully processed siblings', async () => {
    const good = message({ traceId: 'trace-good' });
    const bad = message({ traceId: 'trace-bad' });
    bad.attempts = 5;
    const sink: GatewayTelemetryExhaustionSink = {
      recordExhaustion: vi.fn(async () => {
        throw new Error('R2 unavailable');
      }),
    };
    const consumer = new CloudflareGatewayTelemetryQueueConsumer(batch([good, bad]), { sink });

    await expect(
      consumer.consume(async (body) => {
        if (body.traceId === 'trace-bad') throw new Error('writer unavailable');
      }),
    ).resolves.toBeUndefined();

    expect(good.ack).toHaveBeenCalledOnce();
    expect(good.retry).not.toHaveBeenCalled();
    expect(bad.ack).not.toHaveBeenCalled();
    expect(bad.retry).toHaveBeenCalledOnce();
  });

  it('fails closed without a sink so a terminal message stays redeliverable', async () => {
    const msg = message();
    msg.attempts = 5;
    const consumer = new CloudflareGatewayTelemetryQueueConsumer(batch([msg]));

    await expect(
      consumer.consume(async () => {
        throw new Error('writer unavailable');
      }),
    ).rejects.toThrow('gateway telemetry exhausted without an exhaustion sink');

    expect(msg.ack).not.toHaveBeenCalled();
    expect(msg.retry).not.toHaveBeenCalled();
  });
});
