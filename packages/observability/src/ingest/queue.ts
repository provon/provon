/**
 * Ingestion queue contract.
 *
 * The OTLP ingest path stages raw OTLP payloads as blobs and enqueues a small
 * job descriptor referencing the raw blob. A background worker (see
 * {@link ./worker.ts}) drains the queue, decodes/enriches the
 * payload, and flushes projected records into the telemetry stores.
 *
 * This file is the single source of truth for the cross-runtime ingest job
 * shape — Node, Workers, and tests
 * implement the same interface.
 */

/** OTLP signal kind carried by an ingest job. */
export type IngestSignal = 'traces' | 'logs' | 'metrics';

/**
 * OTLP signals Provon currently exposes over its OTLP HTTP routes. The `logs` and
 * `metrics` members of {@link IngestSignal} remain reserved end-to-end (routing,
 * queue, and storage) but are not enabled — their OTLP routes return
 * `OTLP_SIGNAL_NOT_ENABLED`.
 */
export const ENABLED_OTLP_SIGNALS = ['traces'] as const satisfies readonly IngestSignal[];

/** Raw payload format persisted in the BlobStore. */
export type IngestPayloadFormat = 'otlp_http_json_v1' | 'otlp_http_protobuf_v1';

/** Job descriptor — small, serializable, durable. */
export interface IngestJob {
  /** Unique job id. Producers assign this when enqueuing. */
  id: string;
  /** Organization used by runtimes that physically route telemetry storage. */
  organizationId: string;
  /** Globally unique project identifier used for logical isolation. */
  projectId: string;
  /** OTLP signal carried by the raw payload. */
  signal: IngestSignal;
  /** Decoded payload format persisted in the BlobStore. */
  payloadFormat: IngestPayloadFormat;
  /** Original Content-Type header, retained for debugging/replay. */
  contentType: string;
  /** Encoding of the staged BlobStore payload. Async OTLP staging stores decoded bytes. */
  contentEncoding?: 'identity' | 'gzip' | 'deflate';
  /** BlobStore key holding the staged decoded OTLP payload. */
  blobKey: string;
  /** Hash of the staged payload bytes/string. */
  payloadContentHash: string;
  /** Stable key used by producers/replay tooling to deduplicate jobs. */
  idempotencyKey: string;
  /** Size of the blob body in bytes (best-effort, for metrics). */
  sizeBytes: number;
  /** Wall-clock time the job was created. */
  createdAtMs: number;
}

export interface IngestBackpressureStatus {
  /** True when producers should stop accepting more work for this scope. */
  readonly isBackpressured: boolean;
  /** Human-readable reason suitable for logs and API error details. */
  readonly reason?: string;
  /** Current queued/in-flight jobs counted by the implementation. */
  readonly pendingJobs?: number;
  /** Configured soft limit that triggered backpressure. */
  readonly maxPendingJobs?: number;
  /** Optional retry hint for producers. */
  readonly retryAfterMs?: number;
}

export class IngestBackpressureError extends Error {
  readonly status: IngestBackpressureStatus;

  constructor(status: IngestBackpressureStatus) {
    super(status.reason ?? 'OTLP ingest queue is temporarily backpressured');
    this.name = 'IngestBackpressureError';
    this.status = status;
  }
}

export function isIngestBackpressureError(error: unknown): error is IngestBackpressureError {
  return (
    error instanceof IngestBackpressureError ||
    (typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      error.name === 'IngestBackpressureError' &&
      'status' in error)
  );
}

export interface IngestAdmissionStateStore {
  getPendingJobs(input: {
    projectId: string;
    signal: IngestSignal;
    nowMs: number;
  }): Promise<number>;

  reserve(input: {
    job: IngestJob;
    maxPendingJobs: number;
    nowMs: number;
  }): Promise<IngestBackpressureStatus>;

  release(input: {
    job: Pick<IngestJob, 'id' | 'projectId' | 'signal'>;
    nowMs: number;
  }): Promise<void>;

  releaseMany?(input: {
    jobs: readonly Pick<IngestJob, 'id' | 'projectId' | 'signal'>[];
    nowMs: number;
  }): Promise<void>;
}

export interface IngestDeadLetterJob extends IngestJob {
  /** Final failure that moved the job out of the retry path. */
  readonly error: string;
  /** Attempts consumed before dead-lettering. */
  readonly attempts: number;
  /** Permanent failure timestamp. */
  readonly deadLetteredAtMs: number;
}

/**
 * Claimed job — a job that has been atomically reserved for processing.
 *
 * The worker calls `ack(claim)` after success and `nack(claim, error)` after
 * failure. Implementations choose whether to retry on nack.
 */
export interface ClaimedIngestJob extends IngestJob {
  /** Implementation-defined opaque token. Workers MUST round-trip it on ack/nack. */
  readonly receipt: unknown;
  /** Number of times this job has been delivered (1-based on first attempt). */
  readonly attempts: number;
  /** Best-effort upper bound on attempts. Reaching this should mark the job failed. */
  readonly maxAttempts: number;
}

/**
 * IngestQueue extends the simple {@link Queue} producer interface with the
 * worker-facing claim/ack/nack methods required for an at-least-once durable
 * pipeline.
 *
 * Implementations:
 *   - Node self-host: NodeFileIngestQueue (@provon/node-server)
 *   - Cloudflare Worker: CloudflareIngestQueue
 *     (services/cloudflare/src/platform/queues/ingest-queue.ts)
 *   - Tests: InMemoryIngestQueue
 */
export interface IngestQueue {
  /** Accept one staged ingest job for durable processing. */
  enqueue(job: IngestJob): Promise<void>;
  /**
   * Optional producer-side capacity check. Implementations can return a scoped
   * view (project/signal) or a global view, depending on what the backend can
   * query efficiently.
   */
  getBackpressure?(opts: {
    projectId: string;
    signal: IngestSignal;
    nowMs?: number;
  }): Promise<IngestBackpressureStatus>;

  /**
   * Atomically reserve up to `max` pending jobs whose `nextRunAt <= nowMs`.
   * Implementations MUST mark claimed jobs invisible to other workers until
   * `ack` or `nack` is called or the lease expires.
   *
   * Returns an empty array when no work is available.
   */
  claim(opts: { max: number; lockMs: number; nowMs?: number }): Promise<ClaimedIngestJob[]>;

  /** Mark a claimed job successfully completed. */
  ack(claim: ClaimedIngestJob): Promise<void>;

  /** Complete multiple claims with one backend round trip when supported. */
  ackMany?(claims: readonly ClaimedIngestJob[]): Promise<void>;

  /**
   * Release a claimed job without treating it as a processing failure.
   * Cloudflare Queue implementations must explicitly retry/redeliver the
   * message because delivered messages are not worker-managed leases.
   */
  defer(claim: ClaimedIngestJob, opts?: { nowMs?: number }): Promise<void>;

  /**
   * Extend the lease of still-processing claims so a long decode/flush tick
   * does not lose its claim before finishing. Runtimes whose delivery is not
   * lease-based (Cloudflare Queues) omit this. Implementations MUST skip claims
   * whose receipt no longer matches (the lease was already lost and reclaimed).
   */
  renew?(
    claims: readonly ClaimedIngestJob[],
    opts: { lockMs: number; nowMs?: number },
  ): Promise<void>;

  /**
   * Mark a claimed job failed.
   *
   * If `attempts < maxAttempts`, the job SHOULD be re-scheduled with backoff;
   * otherwise it SHOULD be marked permanently failed.
   */
  nack(claim: ClaimedIngestJob, opts: { error: string; nowMs?: number }): Promise<void>;

  /** Optional operator-facing dead-letter sink hook for runtimes that support it. */
  deadLetter?(job: IngestDeadLetterJob): Promise<void>;

  /**
   * True when this queue's terminal sink keeps the raw staged payload replayable
   * (a durable exhaustion record plus a preserved or copied blob). The worker
   * must then leave terminal-failed staged blobs in place instead of deleting
   * them. Absent/false means the queue does not own durable replay and the
   * worker may delete the staged payload after terminal processing. Retention
   * TTLs, copy targets and lifecycle rules remain runtime policy, not contract.
   */
  readonly retainsTerminalStagedPayload?: boolean;
}
