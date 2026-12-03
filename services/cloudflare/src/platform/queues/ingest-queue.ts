import type {
  ClaimedIngestJob,
  IngestAdmissionStateStore,
  IngestBackpressureStatus,
  IngestDeadLetterJob,
  IngestJob,
  IngestQueue,
} from '@provon/observability/ingest/queue';
import { IngestBackpressureError as BackpressureError } from '@provon/observability/ingest/queue';
import {
  retryDelaySeconds,
  type CloudflareMessageBatch,
  type CloudflareQueueBinding,
  type CloudflareQueueMessage,
} from './queue-message.js';

// Cloudflare ingest keeps business retry exhaustion in the runtime instead of
// relying on consumer-level dead_letter_queue. That preserves the enriched DLQ
// shape and lets us release D1 admission reservations before acking the source.
const DEFAULT_INGEST_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_BASE_SECONDS = 1;
const DEFAULT_RETRY_MAX_SECONDS = 60;
const DEFAULT_MAX_PENDING_JOBS = 10_000;

/**
 * Terminal-failure sink used when no deployed DLQ queue binding is wired. The
 * sink must copy the staged blob and persist a replayable manifest before the
 * source message is acked; rejecting keeps the message redeliverable.
 */
export interface CloudflareIngestExhaustionSink {
  recordExhaustion(
    job: IngestDeadLetterJob,
    context: { readonly maxAttempts: number; readonly messageId?: string },
  ): Promise<void>;
}

/**
 * IngestQueue backed by a Cloudflare Queue binding.
 *
 * Producer side: `enqueue()` forwards to the binding's `send()`.
 *
 * Consumer side: Cloudflare delivers messages to the Worker `queue()`
 * handler in a batch, not on demand. Queue handlers create a short-lived
 * consumer cursor from `consumer(batch)` and pass that cursor to workers.
 */
export class CloudflareIngestQueue implements IngestQueue {
  private readonly producer: CloudflareQueueBinding<IngestJob>;
  private readonly maxAttempts: number;
  private readonly retryBaseSeconds: number;
  private readonly retryMaxSeconds: number;
  private readonly maxPendingJobs: number;
  private readonly admissionState?: IngestAdmissionStateStore;
  private readonly deadLetterBinding?: CloudflareQueueBinding<IngestDeadLetterJob>;
  private readonly exhaustionSink?: CloudflareIngestExhaustionSink;
  readonly retainsTerminalStagedPayload: boolean;

  constructor(opts: {
    binding: CloudflareQueueBinding<IngestJob>;
    maxAttempts?: number;
    retryBaseSeconds?: number;
    retryMaxSeconds?: number;
    maxPendingJobs?: number;
    admissionState?: IngestAdmissionStateStore;
    deadLetterBinding?: CloudflareQueueBinding<IngestDeadLetterJob>;
    exhaustionSink?: CloudflareIngestExhaustionSink;
  }) {
    this.producer = opts.binding;
    this.maxAttempts = opts.maxAttempts ?? DEFAULT_INGEST_MAX_ATTEMPTS;
    this.retryBaseSeconds = opts.retryBaseSeconds ?? DEFAULT_RETRY_BASE_SECONDS;
    this.retryMaxSeconds = opts.retryMaxSeconds ?? DEFAULT_RETRY_MAX_SECONDS;
    this.maxPendingJobs = opts.maxPendingJobs ?? DEFAULT_MAX_PENDING_JOBS;
    this.admissionState = opts.admissionState;
    this.deadLetterBinding = opts.deadLetterBinding;
    this.exhaustionSink = opts.exhaustionSink;
    this.retainsTerminalStagedPayload = Boolean(opts.deadLetterBinding ?? opts.exhaustionSink);
  }

  async enqueue(job: IngestJob): Promise<void> {
    const nowMs = Date.now();
    const reservation = await this.reserveAdmission(job, nowMs);
    if (reservation.isBackpressured) {
      throw new BackpressureError(reservation);
    }
    try {
      await this.producer.send(job);
    } catch (err) {
      await this.releaseAdmission(job, Date.now()).catch(() => {});
      throw err;
    }
  }

  async getBackpressure(opts: Parameters<NonNullable<IngestQueue['getBackpressure']>>[0]) {
    if (!this.admissionState) return { isBackpressured: false };
    const pendingJobs = await this.admissionState.getPendingJobs({
      projectId: opts.projectId,
      signal: opts.signal,
      nowMs: opts.nowMs ?? Date.now(),
    });
    const isBackpressured = pendingJobs >= this.maxPendingJobs;
    return {
      isBackpressured,
      ...(isBackpressured
        ? { reason: `ingest queue has ${pendingJobs} pending/in-flight jobs` }
        : {}),
      pendingJobs,
      maxPendingJobs: this.maxPendingJobs,
      ...(isBackpressured ? { retryAfterMs: this.retryMaxSeconds * 1_000 } : {}),
    };
  }

  async claim(opts: { max: number; lockMs: number; nowMs?: number }): Promise<ClaimedIngestJob[]> {
    void opts;
    return [];
  }

  async ack(): Promise<void> {}

  async defer(): Promise<void> {}

  async nack(): Promise<void> {}

  async deadLetter(job: IngestDeadLetterJob): Promise<void> {
    await sendIngestDeadLetter(job, this.deadLetterBinding);
  }

  consumer(batch: CloudflareMessageBatch<IngestJob>): CloudflareIngestQueueConsumer {
    return new CloudflareIngestQueueConsumer({
      batch,
      maxAttempts: this.maxAttempts,
      retryBaseSeconds: this.retryBaseSeconds,
      retryMaxSeconds: this.retryMaxSeconds,
      ...(this.admissionState ? { admissionState: this.admissionState } : {}),
      deadLetterBinding: this.deadLetterBinding,
      ...(this.exhaustionSink ? { exhaustionSink: this.exhaustionSink } : {}),
      retainsTerminalStagedPayload: this.retainsTerminalStagedPayload,
    });
  }

  private async reserveAdmission(job: IngestJob, nowMs: number): Promise<IngestBackpressureStatus> {
    if (!this.admissionState) return { isBackpressured: false };
    return this.admissionState.reserve({
      job,
      maxPendingJobs: this.maxPendingJobs,
      nowMs,
    });
  }

  private async releaseAdmission(job: IngestJob, nowMs: number): Promise<void> {
    await this.admissionState?.release({ job, nowMs });
  }
}

class CloudflareIngestQueueConsumer implements IngestQueue {
  private readonly batch: CloudflareMessageBatch<IngestJob>;
  private readonly maxAttempts: number;
  private readonly retryBaseSeconds: number;
  private readonly retryMaxSeconds: number;
  private readonly admissionState?: IngestAdmissionStateStore;
  private readonly deadLetterBinding?: CloudflareQueueBinding<IngestDeadLetterJob>;
  private readonly exhaustionSink?: CloudflareIngestExhaustionSink;
  readonly retainsTerminalStagedPayload: boolean;
  private readonly claimed = new Set<CloudflareQueueMessage<IngestJob>>();

  constructor(opts: {
    batch: CloudflareMessageBatch<IngestJob>;
    maxAttempts: number;
    retryBaseSeconds: number;
    retryMaxSeconds: number;
    admissionState?: IngestAdmissionStateStore;
    deadLetterBinding?: CloudflareQueueBinding<IngestDeadLetterJob>;
    exhaustionSink?: CloudflareIngestExhaustionSink;
    retainsTerminalStagedPayload: boolean;
  }) {
    this.batch = opts.batch;
    this.maxAttempts = opts.maxAttempts;
    this.retryBaseSeconds = opts.retryBaseSeconds;
    this.retryMaxSeconds = opts.retryMaxSeconds;
    this.admissionState = opts.admissionState;
    this.deadLetterBinding = opts.deadLetterBinding;
    this.exhaustionSink = opts.exhaustionSink;
    this.retainsTerminalStagedPayload = opts.retainsTerminalStagedPayload;
  }

  async enqueue(): Promise<void> {
    throw new Error('Cloudflare queue batch consumer cannot enqueue jobs');
  }

  async claim(opts: { max: number; lockMs: number; nowMs?: number }): Promise<ClaimedIngestJob[]> {
    void opts.lockMs;
    void opts.nowMs;
    if (opts.max <= 0) return [];
    const out: ClaimedIngestJob[] = [];
    for (const message of this.batch.messages) {
      if (this.claimed.has(message)) continue;
      this.claimed.add(message);
      out.push(this.messageToClaim(message));
      if (out.length >= opts.max) break;
    }
    return out;
  }

  async ack(claim: ClaimedIngestJob): Promise<void> {
    await this.ackMany([claim]);
  }

  async ackMany(claims: readonly ClaimedIngestJob[]): Promise<void> {
    if (claims.length === 0) return;
    const messages = claims.map((claim) => claim.receipt as CloudflareQueueMessage<IngestJob>);
    await this.releaseAdmissions(
      messages.map((message) => message.body),
      Date.now(),
    );
    for (const message of messages) {
      message.ack();
    }
  }

  async defer(claim: ClaimedIngestJob): Promise<void> {
    const message = claim.receipt as CloudflareQueueMessage<IngestJob>;
    message.retry();
  }

  async nack(claim: ClaimedIngestJob, opts: { error: string; nowMs?: number }): Promise<void> {
    const message = claim.receipt as CloudflareQueueMessage<IngestJob>;
    const nowMs = opts.nowMs ?? Date.now();
    if (claim.attempts >= claim.maxAttempts) {
      // Persist evidence before releasing admission or acking. A sink failure
      // throws before either side effect, so the message stays redeliverable.
      await this.persistTerminalRecord(
        {
          ...message.body,
          error: opts.error,
          attempts: claim.attempts,
          deadLetteredAtMs: nowMs,
        },
        message.id,
      );
      await this.releaseAdmissions([message.body], nowMs);
      message.ack();
      return;
    }
    message.retry({
      delaySeconds: retryDelaySeconds(claim.attempts, this.retryBaseSeconds, this.retryMaxSeconds),
    });
  }

  async deadLetter(job: IngestDeadLetterJob): Promise<void> {
    await sendIngestDeadLetter(job, this.deadLetterBinding);
  }

  private async persistTerminalRecord(
    record: IngestDeadLetterJob,
    physicalMessageId: string,
  ): Promise<void> {
    // The assembled sink writes the durable R2 manifest first and only then
    // sends the optional DLQ notification. A bare binding (no sink) remains a
    // test/neutral fallback; with neither path the message must redeliver.
    if (this.exhaustionSink) {
      await this.exhaustionSink.recordExhaustion(record, {
        maxAttempts: this.maxAttempts,
        messageId: physicalMessageId,
      });
      return;
    }
    if (this.deadLetterBinding) {
      await this.deadLetterBinding.send(record);
      return;
    }
    throw new Error(
      `ingest job exhausted without a terminal sink: jobId=${record.id} signal=${record.signal}`,
    );
  }

  private async releaseAdmissions(jobs: readonly IngestJob[], nowMs: number): Promise<void> {
    if (!this.admissionState || jobs.length === 0) return;
    if (this.admissionState.releaseMany) {
      await this.admissionState.releaseMany({ jobs, nowMs });
      return;
    }
    await Promise.all(jobs.map((job) => this.admissionState!.release({ job, nowMs })));
  }

  private messageToClaim(message: CloudflareQueueMessage<IngestJob>): ClaimedIngestJob {
    const job = message.body;
    const attempts = message.attempts ?? 1;
    return {
      id: job.id,
      organizationId: job.organizationId,
      projectId: job.projectId,
      signal: job.signal,
      payloadFormat: job.payloadFormat,
      contentType: job.contentType,
      ...(job.contentEncoding ? { contentEncoding: job.contentEncoding } : {}),
      blobKey: job.blobKey,
      payloadContentHash: job.payloadContentHash,
      idempotencyKey: job.idempotencyKey,
      sizeBytes: job.sizeBytes,
      createdAtMs: job.createdAtMs,
      attempts,
      maxAttempts: this.maxAttempts,
      receipt: message,
    };
  }
}

async function sendIngestDeadLetter(
  job: IngestDeadLetterJob,
  binding: CloudflareQueueBinding<IngestDeadLetterJob> | undefined,
): Promise<void> {
  if (!binding) {
    console.error('[cloudflare-ingest-queue] dead-lettered ingest job', {
      id: job.id,
      projectId: job.projectId,
      signal: job.signal,
      attempts: job.attempts,
      error: job.error,
    });
    return;
  }
  await binding.send(job);
}
