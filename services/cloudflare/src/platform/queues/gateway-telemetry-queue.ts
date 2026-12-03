import type { GatewayTelemetryQueueMessage } from '@provon/gateway/telemetry/queue';
import {
  retryDelaySeconds,
  type CloudflareMessageBatch,
  type CloudflareQueueMessage,
} from './queue-message.js';

/**
 * Terminal failure recorded for one gateway telemetry queue message. The sink
 * owns queue-bond DLQ delivery or R2 manifest persistence; this consumer only
 * decides retry versus exhaustion and never invokes metering itself.
 */
export interface GatewayTelemetryExhaustionRecord {
  readonly messageId: string;
  readonly original: GatewayTelemetryQueueMessage;
  readonly error: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly deadLetteredAtMs: number;
}

export interface GatewayTelemetryExhaustionSink {
  recordExhaustion(record: GatewayTelemetryExhaustionRecord): Promise<void>;
}

export interface CloudflareGatewayTelemetryQueueConsumerOptions {
  readonly maxAttempts?: number;
  readonly retryBaseSeconds?: number;
  readonly retryMaxSeconds?: number;
  readonly sink?: GatewayTelemetryExhaustionSink;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_BASE_SECONDS = 1;
const DEFAULT_RETRY_MAX_SECONDS = 60;

/**
 * Per-message capped consumer for `provon-gateway-telemetry`. Success acks;
 * below the cap retries with backoff; at the cap the sink must persist the
 * record before acking. A missing/failing sink rejects instead of acking so a
 * poisoned message cannot be dropped silently, matching the summary queue
 * fail-closed contract.
 */
export class CloudflareGatewayTelemetryQueueConsumer {
  private readonly batch: CloudflareMessageBatch<GatewayTelemetryQueueMessage>;
  private readonly maxAttempts: number;
  private readonly retryBaseSeconds: number;
  private readonly retryMaxSeconds: number;
  private readonly sink?: GatewayTelemetryExhaustionSink;

  constructor(
    batch: CloudflareMessageBatch<GatewayTelemetryQueueMessage>,
    options: CloudflareGatewayTelemetryQueueConsumerOptions = {},
  ) {
    this.batch = batch;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryBaseSeconds = options.retryBaseSeconds ?? DEFAULT_RETRY_BASE_SECONDS;
    this.retryMaxSeconds = options.retryMaxSeconds ?? DEFAULT_RETRY_MAX_SECONDS;
    this.sink = options.sink;
  }

  async consume(
    process: (message: GatewayTelemetryQueueMessage) => Promise<void>,
    now: () => number = Date.now,
  ): Promise<void> {
    for (const message of this.batch.messages) {
      await this.processOne(message, process, now);
    }
  }

  private async processOne(
    message: CloudflareQueueMessage<GatewayTelemetryQueueMessage>,
    process: (body: GatewayTelemetryQueueMessage) => Promise<void>,
    now: () => number,
  ): Promise<void> {
    try {
      await process(message.body);
      message.ack();
      return;
    } catch (error) {
      const attempts = message.attempts ?? 1;
      if (attempts < this.maxAttempts) {
        message.retry({
          delaySeconds: retryDelaySeconds(attempts, this.retryBaseSeconds, this.retryMaxSeconds),
        });
        return;
      }
      if (!this.sink) {
        // Missing sink is an assembly/config defect; fail the batch so the
        // deployment redelivers rather than dropping the message silently.
        throw new Error(
          `gateway telemetry exhausted without an exhaustion sink: messageId=${message.id}`,
        );
      }
      const record = {
        messageId: message.id,
        original: message.body,
        error: error instanceof Error ? error.message : String(error),
        attempts,
        maxAttempts: this.maxAttempts,
        deadLetteredAtMs: now(),
      };
      try {
        await this.sink.recordExhaustion(record);
        message.ack();
      } catch (sinkError) {
        // Per-message isolation: a terminal sink failure (for example a
        // transient R2 write) redelivers only this message; siblings already
        // processed in this batch are not blocked or retried wholesale.
        console.warn('[gateway-telemetry] terminal sink failed; redelivering message', {
          messageId: message.id,
          error: sinkError instanceof Error ? sinkError.message : String(sinkError),
        });
        message.retry({
          delaySeconds: retryDelaySeconds(attempts, this.retryBaseSeconds, this.retryMaxSeconds),
        });
      }
    }
  }
}
