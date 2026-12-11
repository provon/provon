import type {
  TraceSummaryMaterializationInput,
  TraceSummaryMaterializationJob,
  TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';
import { normalizeTraceSummaryMaterializationTargets } from '@provon/observability/trace-summary/materialization';
import {
  retryDelaySeconds,
  type CloudflareMessageBatch,
  type CloudflareQueueBinding,
  type CloudflareQueueMessage,
} from './queue-message.js';

export interface CloudflareTraceSummaryMaterializationMessage {
  kind: 'telemetry.summary_materialization';
  projectId: string;
  traceIds: readonly string[];
  eventDate?: string;
  createdAtMs: number;
}

/**
 * Exhausted materialization job persisted to the operator summary DLQ after
 * retry policy exhaustion. Deliberately a separate record kind from ingest
 * dead-letter payloads: summary groups carry trace ids and an event date, not
 * ingest blob admission metadata, so the two sinks must not be conflated into
 * one shared shape.
 */
export interface CloudflareTraceSummaryMaterializationDeadLetterRecord {
  kind: 'telemetry.summary_materialization.dead_letter';
  projectId: string;
  /** Platform Queue message id from the exhausted receipt; stable replay/dedupe key. */
  sourceMessageId: string;
  traceIds: readonly string[];
  eventDate?: string;
  createdAtMs: number;
  attempts: number;
  maxAttempts: number;
  error: string;
  deadLetteredAtMs: number;
}

/**
 * Terminal-failure sink for summary materialization. The assembled sink writes
 * the durable R2 manifest first (summary records carry no raw blob) and then
 * performs the optional DLQ notification; rejecting keeps the message
 * redeliverable instead of acking a lost fact.
 */
export interface CloudflareSummaryExhaustionSink {
  recordExhaustion(record: CloudflareTraceSummaryMaterializationDeadLetterRecord): Promise<void>;
}

const DEFAULT_SUMMARY_MAX_ATTEMPTS = 7;
/**
 * Summary projection reads the spans the ingest tick just appended, and that
 * read path can trail the append commit by seconds to minutes. A short grace
 * period before the first attempt turns ordinary lag into a success instead of
 * a retry, and the retries then stay in seconds at first: the previous
 * 30/60/120/240s schedule amplified a one-second visibility miss into minutes of
 * missing traces on every surface that reads summaries. The tail still reaches
 * several minutes so a slow warehouse commit is not dead-lettered early.
 */
const DEFAULT_SUMMARY_INITIAL_DELAY_SECONDS = 2;
const DEFAULT_SUMMARY_RETRY_BASE_SECONDS = 5;
const DEFAULT_SUMMARY_RETRY_MAX_SECONDS = 300;
/** Caps one message so a large dirty-trace set cannot exceed the message size limit. */
const SUMMARY_MESSAGE_MAX_TRACE_IDS = 100;

export class CloudflareTraceSummaryMaterializationQueue implements TraceSummaryMaterializationQueue {
  private readonly producer: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationMessage>;
  private readonly deadLetterBinding?: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationDeadLetterRecord>;
  private readonly exhaustionSink?: CloudflareSummaryExhaustionSink;
  private readonly maxAttempts: number;
  private readonly initialDelaySeconds: number;
  private readonly retryBaseSeconds: number;
  private readonly retryMaxSeconds: number;

  constructor(opts: {
    binding: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationMessage>;
    deadLetterBinding?: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationDeadLetterRecord>;
    exhaustionSink?: CloudflareSummaryExhaustionSink;
    maxAttempts?: number;
    initialDelaySeconds?: number;
    retryBaseSeconds?: number;
    retryMaxSeconds?: number;
  }) {
    this.producer = opts.binding;
    this.deadLetterBinding = opts.deadLetterBinding;
    this.exhaustionSink = opts.exhaustionSink;
    this.maxAttempts = opts.maxAttempts ?? DEFAULT_SUMMARY_MAX_ATTEMPTS;
    this.initialDelaySeconds = opts.initialDelaySeconds ?? DEFAULT_SUMMARY_INITIAL_DELAY_SECONDS;
    this.retryBaseSeconds = opts.retryBaseSeconds ?? DEFAULT_SUMMARY_RETRY_BASE_SECONDS;
    this.retryMaxSeconds = opts.retryMaxSeconds ?? DEFAULT_SUMMARY_RETRY_MAX_SECONDS;
  }

  async requestTraceSummaryMaterialization(
    projectId: string,
    targets: readonly TraceSummaryMaterializationInput[],
  ): Promise<void> {
    const now = Date.now();
    const normalizedTargets = normalizeTraceSummaryMaterializationTargets(targets);
    const messages = summaryMaterializationMessages(projectId, normalizedTargets, now);
    await Promise.all(
      messages.map((message) =>
        this.producer.send(
          message,
          this.initialDelaySeconds > 0 ? { delaySeconds: this.initialDelaySeconds } : undefined,
        ),
      ),
    );
    if (normalizedTargets.length > 0) {
      console.info('[telemetry-summary-materialization] enqueued dirty traces', {
        projectId,
        traceCount: normalizedTargets.length,
        messageCount: messages.length,
        delaySeconds: this.initialDelaySeconds,
      });
    }
  }

  async claim(opts: {
    max: number;
    lockMs: number;
    nowMs?: number;
  }): Promise<TraceSummaryMaterializationJob[]> {
    void opts;
    return [];
  }

  async ack(): Promise<void> {}

  async nack(): Promise<void> {}

  consumer(
    batch: CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>,
  ): CloudflareTraceSummaryMaterializationQueueConsumer {
    return new CloudflareTraceSummaryMaterializationQueueConsumer({
      batch,
      maxAttempts: this.maxAttempts,
      retryBaseSeconds: this.retryBaseSeconds,
      retryMaxSeconds: this.retryMaxSeconds,
      ...(this.deadLetterBinding ? { deadLetterBinding: this.deadLetterBinding } : {}),
      ...(this.exhaustionSink ? { exhaustionSink: this.exhaustionSink } : {}),
    });
  }
}

class CloudflareTraceSummaryMaterializationQueueConsumer implements TraceSummaryMaterializationQueue {
  private readonly batch: CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>;
  private readonly deadLetterBinding?: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationDeadLetterRecord>;
  private readonly exhaustionSink?: CloudflareSummaryExhaustionSink;
  private readonly maxAttempts: number;
  private readonly retryBaseSeconds: number;
  private readonly retryMaxSeconds: number;
  private readonly claimed = new Set<
    CloudflareQueueMessage<CloudflareTraceSummaryMaterializationMessage>
  >();

  constructor(opts: {
    batch: CloudflareMessageBatch<CloudflareTraceSummaryMaterializationMessage>;
    maxAttempts: number;
    retryBaseSeconds: number;
    retryMaxSeconds: number;
    deadLetterBinding?: CloudflareQueueBinding<CloudflareTraceSummaryMaterializationDeadLetterRecord>;
    exhaustionSink?: CloudflareSummaryExhaustionSink;
  }) {
    this.batch = opts.batch;
    this.maxAttempts = opts.maxAttempts;
    this.retryBaseSeconds = opts.retryBaseSeconds;
    this.retryMaxSeconds = opts.retryMaxSeconds;
    this.deadLetterBinding = opts.deadLetterBinding;
    this.exhaustionSink = opts.exhaustionSink;
  }

  async requestTraceSummaryMaterialization(): Promise<void> {
    throw new Error('Cloudflare summary queue batch consumer cannot enqueue jobs');
  }

  async claim(opts: {
    max: number;
    lockMs: number;
    nowMs?: number;
  }): Promise<TraceSummaryMaterializationJob[]> {
    void opts.lockMs;
    void opts.nowMs;
    if (opts.max <= 0) return [];
    const out: TraceSummaryMaterializationJob[] = [];
    for (const message of this.batch.messages) {
      if (this.claimed.has(message)) continue;
      this.claimed.add(message);
      out.push(this.messageToJob(message));
      if (out.length >= opts.max) break;
    }
    return out;
  }

  async ack(jobs: readonly TraceSummaryMaterializationJob[]): Promise<void> {
    for (const job of jobs) this.messageFor(job).ack();
  }

  async defer(jobs: readonly TraceSummaryMaterializationJob[]): Promise<void> {
    for (const job of jobs) this.messageFor(job).retry();
  }

  async nack(
    jobs: readonly TraceSummaryMaterializationJob[],
    opts: { error: string; nowMs?: number },
  ): Promise<void> {
    const deadLetteredAtMs = opts.nowMs ?? Date.now();
    for (const job of jobs) {
      const message = this.messageFor(job);
      if (job.attempts >= job.maxAttempts) {
        // Persist the exhausted record before acknowledging. The assembled sink
        // writes the durable R2 manifest first and performs the optional DLQ
        // notification afterwards; a missing durable path or a sink failure
        // propagates before any ack, so the source message stays redeliverable.
        const record = this.deadLetterRecord(message, job, opts.error, deadLetteredAtMs);
        if (this.exhaustionSink) {
          await this.exhaustionSink.recordExhaustion(record);
        } else if (this.deadLetterBinding) {
          await this.deadLetterBinding.send(record);
        } else {
          await sendSummaryMaterializationDeadLetter(record, undefined);
        }
        message.ack();
        continue;
      }
      message.retry({
        delaySeconds: retryDelaySeconds(job.attempts, this.retryBaseSeconds, this.retryMaxSeconds),
      });
    }
  }

  private deadLetterRecord(
    message: CloudflareQueueMessage<CloudflareTraceSummaryMaterializationMessage>,
    job: TraceSummaryMaterializationJob,
    error: string,
    deadLetteredAtMs: number,
  ): CloudflareTraceSummaryMaterializationDeadLetterRecord {
    return {
      kind: 'telemetry.summary_materialization.dead_letter',
      projectId: job.projectId,
      sourceMessageId: message.id,
      traceIds: job.traceIds,
      ...(job.eventDate ? { eventDate: job.eventDate } : {}),
      createdAtMs: message.body.createdAtMs,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      error,
      deadLetteredAtMs,
    };
  }

  private messageFor(
    job: TraceSummaryMaterializationJob,
  ): CloudflareQueueMessage<CloudflareTraceSummaryMaterializationMessage> {
    return job.receipt as CloudflareQueueMessage<CloudflareTraceSummaryMaterializationMessage>;
  }

  private messageToJob(
    message: CloudflareQueueMessage<CloudflareTraceSummaryMaterializationMessage>,
  ): TraceSummaryMaterializationJob {
    const body = message.body;
    return {
      projectId: body.projectId,
      traceIds: body.traceIds,
      ...(body.eventDate ? { eventDate: body.eventDate } : {}),
      attempts: message.attempts ?? 1,
      maxAttempts: this.maxAttempts,
      receipt: message,
    };
  }
}

export function isCloudflareTraceSummaryMaterializationMessage(
  value: unknown,
): value is CloudflareTraceSummaryMaterializationMessage {
  return Boolean(
    value &&
    typeof value === 'object' &&
    (value as { kind?: unknown }).kind === 'telemetry.summary_materialization' &&
    Array.isArray((value as { traceIds?: unknown }).traceIds) &&
    (value as { traceIds: unknown[] }).traceIds.length > 0 &&
    (value as { traceIds: unknown[] }).traceIds.length <= SUMMARY_MESSAGE_MAX_TRACE_IDS &&
    (value as { traceIds: unknown[] }).traceIds.every(
      (traceId) => typeof traceId === 'string' && traceId.trim().length > 0,
    ) &&
    (!('eventDate' in value) || typeof (value as { eventDate?: unknown }).eventDate === 'string'),
  );
}

/**
 * Groups dirty traces by event date, then chunks each group to the message limit.
 *
 * Grouping by date keeps one message addressable to a single Iceberg partition;
 * chunking keeps each message under the queue's size limit.
 */
function summaryMaterializationMessages(
  projectId: string,
  targets: ReturnType<typeof normalizeTraceSummaryMaterializationTargets>,
  createdAtMs: number,
): CloudflareTraceSummaryMaterializationMessage[] {
  const traceIdsByEventDate = new Map<string, string[]>();
  for (const target of targets) {
    const eventDate = target.eventDate ?? '';
    const traceIds = traceIdsByEventDate.get(eventDate);
    if (traceIds) {
      traceIds.push(target.traceId);
    } else {
      traceIdsByEventDate.set(eventDate, [target.traceId]);
    }
  }

  const messages: CloudflareTraceSummaryMaterializationMessage[] = [];
  for (const [eventDate, traceIds] of traceIdsByEventDate) {
    for (let offset = 0; offset < traceIds.length; offset += SUMMARY_MESSAGE_MAX_TRACE_IDS) {
      messages.push({
        kind: 'telemetry.summary_materialization',
        projectId,
        traceIds: traceIds.slice(offset, offset + SUMMARY_MESSAGE_MAX_TRACE_IDS),
        ...(eventDate ? { eventDate } : {}),
        createdAtMs,
      });
    }
  }
  return messages;
}

async function sendSummaryMaterializationDeadLetter(
  record: CloudflareTraceSummaryMaterializationDeadLetterRecord,
  binding:
    | CloudflareQueueBinding<CloudflareTraceSummaryMaterializationDeadLetterRecord>
    | undefined,
): Promise<void> {
  if (!binding) {
    throw new Error(
      `Summary materialization exhausted without a dead-letter sink: projectId=${record.projectId} traceCount=${record.traceIds.length} attempts=${record.attempts}; redelivering instead of dropping the message`,
    );
  }
  await binding.send(record);
}
