/**
 * IngestWorker — drains the {@link IngestQueue} and flushes payloads to the
 * telemetry stores.
 *
 * Pipeline:
 *   1. claim() up to `batchSize` due jobs (atomic lease).
 *   2. Drop oversized jobs as invalid before decoding, then fetch and decode
 *      active raw OTLP blobs.
 *   3. Lazily project records and build stable, bounded per-job segments.
 *   4. Flush each segment with one TraceStore.appendSpans /
 *      LogStore.appendLogs / MetricStore.appendMetrics call.
 *   5. Batch-ack jobs whose segments flushed successfully; nack() the rest.
 *      Failures are reported per-job — a poisoned job does not block its
 *      siblings.
 *
 * The worker is runtime-agnostic. Apps schedule it (Node: setInterval loop;
 * Cloudflare Workers: queue handler).
 */
import type {
  TelemetryFactOutcome,
  TelemetryIngestMetering,
} from '../bindings/telemetry-metering.js';
import {
  resolveTelemetryRetentionWindowMs,
  type TelemetryRetentionPolicy,
} from '../bindings/telemetry-retention-policy.js';
import type { OTelLogRecord, OTelMetricPoint, OTelSpan } from '@provon/telemetry-schema';
import { DEFAULT_OTLP_MAX_BATCH_BYTES } from './runtime-options.js';
import { getBlobBodyStream } from '@provon/observability/blob-body';
import { type BlobStore } from '@provon/observability/blob-store';
import type { ProjectActivationStore } from '@provon/tenancy/workspace-store';
import type {
  ClaimedIngestJob,
  IngestDeadLetterJob,
  IngestQueue,
  IngestSignal,
} from '@provon/observability/ingest/queue';
import { iterateOtlpJson, type DecodedOtlpSpanEntry } from '@provon/observability/otlp/decode';
import {
  iterateOtlpLogsJson,
  iterateOtlpMetricsJson,
  type DecodedOtlpLogEntry,
  type DecodedOtlpMetricEntry,
} from '@provon/observability/otlp/telemetry-decode';
import {
  requireOtlpProtobufDecoder,
  type OtlpProtobufDecoders,
} from '@provon/observability/otlp/protobuf';
import {
  OtlpStreamSizeLimitError,
  streamOtlpJsonResourceEnvelopes,
  streamOtlpProtobufResourceFrames,
} from '@provon/observability/otlp/resource-stream';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import { logicalStoredByteLength } from '@provon/metering-store/usage/storage-fact';
import { eventDateFromMs } from '@provon/observability/event-date';
import type { LogStore } from '@provon/observability/log-store';
import type { MetricStore } from '@provon/observability/metric-store';
import type { PreparedSpanWrite, TraceStore } from '@provon/observability/trace/store';
import type {
  TelemetryAppendOptions,
  TelemetryAppendSource,
} from '@provon/observability/telemetry-append';
import type {
  TraceSummaryMaterializationTarget,
  TraceSummaryMaterializationQueue,
} from '@provon/observability/trace-summary/materialization';

import { TraceAttachmentExternalizer } from '@provon/observability/trace/attachments';

/**
 * The neutral worker has no plan catalog; the runtime injects the same
 * {@link TelemetryRetentionPolicy} the retention maintenance job uses. Its
 * category window (SaaS: the plan-derived days; community: indefinite) decides
 * how many whole byte-days an accepted record is granted on the storage meter.
 * An indefinite window or an omitted policy emits no storage byte-days, while
 * telemetry count facts are unaffected.
 */

export interface IngestWorkerOptions {
  queue: IngestQueue;
  /** Shared post-save metering seam; undefined skips billing (local/dev only). */
  telemetryMetering?: TelemetryIngestMetering;
  /**
   * Optional retention policy; when its category window is finite, the
   * post-save metering seam also receives logical byte-days for storage.
   */
  retentionPolicy?: TelemetryRetentionPolicy;
  blobStore: BlobStore;
  traceStore?: TraceStore;
  logStore?: LogStore;
  metricStore?: MetricStore;
  traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  projectActivationStore?: ProjectActivationStore;
  /** Max jobs claimed per tick. Default 50. */
  batchSize?: number;
  /** Lease duration when claiming jobs. Default 60_000 ms. */
  lockMs?: number;
  /** Soft cap on records flushed per group. Larger payloads are split. Default 5_000. */
  flushMaxRows?: number;
  /** Soft cap on bytes flushed per group. Default 8 MiB. */
  flushMaxBytes?: number;
  /** Soft cap on staged payload bytes claimed per tick. */
  maxBatchBytes?: number;
  /** Hard cap on one staged payload. Oversized jobs are acked as invalid. Default: maxBatchBytes. */
  maxJobBytes?: number;
  /**
   * How many staged blobs are fetched and decoded concurrently. Flush groups
   * are still appended serially in claim order; only blob IO and projection
   * run ahead. Default 8.
   */
  decodeConcurrency?: number;
  /** Optional clock for tests. */
  now?: () => number;
  /** Optional error sink. Defaults to console.error. */
  onError?: (error: unknown, job?: ClaimedIngestJob) => void;
  /** Optional sink for per-job validation rejections. Defaults to console.warn. */
  onRejectedRecords?: (event: IngestWorkerRejectedRecords) => void;
  /**
   * Optional quarantine hook for invalid/oversized claims. These validation
   * rejections are not billing facts and are never auto-enqueued for replay.
   * Runtimes write an invalid-ingest manifest when storage is available; staged
   * payload cleanup still follows the queue retention policy. If the hook fails,
   * the worker emits an error warning and keeps the invalid terminal ack path:
   * that warning means durable evidence may be missing and needs manual
   * reconciliation, rather than asserting evidence preservation. Absent keeps
   * the legacy delete path.
   */
  onInvalidClaim?: (claim: ClaimedIngestJob, reason: string, nowMs: number) => Promise<void>;
  /** Optional sink for per-tick metrics. Apps wire this into their telemetry pipeline. */
  onMetrics?: (metrics: IngestWorkerMetrics) => void;
  /** Runtime-owned OTLP protobuf deserializers. JSON ingest does not require these. */
  protobufDecoders?: OtlpProtobufDecoders;
}

export interface IngestWorkerMetrics {
  claimed: number;
  succeeded: number;
  failed: number;
  flushDurationMs: number;
  totalRecords: number;
  rejectedRecords: number;
  jobsWithRejectedRecords: number;
  totalBytes: number;
}

export interface IngestWorkerRejectedRecords {
  jobId: string;
  organizationId: string;
  projectId: string;
  signal: IngestSignal;
  payloadFormat: ClaimedIngestJob['payloadFormat'];
  blobKey: string;
  acceptedRecords: number;
  rejectedRecords: number;
  firstRejectedIndex: number;
  firstRejectedReason: string;
}

export interface IngestTickResult {
  /** Jobs actively handled this tick. Deferred claims are not counted. */
  claimed: number;
  /** Jobs successfully flushed and acked. */
  succeeded: number;
  /** Jobs that failed ingestion or were dropped as invalid. */
  failed: number;
}

const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_LOCK_MS = 60_000;
const DEFAULT_FLUSH_MAX_ROWS = 5_000;
const DEFAULT_FLUSH_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_DECODE_CONCURRENCY = 8;
const TRACE_EXTERNALIZATION_BATCH_SIZE = 100;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

interface FlushGroup {
  organizationId: string;
  projectId: string;
  signal: IngestSignal;
  records: unknown[];
  recordAcceptedAt: number[];
  bytes: number;
  sources: TelemetryAppendSource[];
  /** Ids of jobs whose records contribute to this group. */
  jobIds: Set<string>;
}

type DecodedJobEntry = DecodedOtlpSpanEntry | DecodedOtlpLogEntry | DecodedOtlpMetricEntry;

interface DecodedStreamEntry {
  entry: DecodedJobEntry;
  estimatedRecordBytes: number;
}

interface FullyDecodedJob {
  entries: DecodedStreamEntry[];
}

interface DecodedJobStats {
  acceptedRecords: number;
  rejectedRecords: number;
  firstRejected?: { index: number; reason: string };
}

/** Stateless per-tick worker. Apps own scheduling. */
export class IngestWorker {
  private readonly telemetryMetering?: TelemetryIngestMetering;
  private readonly retentionPolicy?: TelemetryRetentionPolicy;
  private readonly queue: IngestQueue;
  private readonly blobStore: BlobStore;
  private readonly traceStore?: TraceStore;
  private readonly logStore?: LogStore;
  private readonly metricStore?: MetricStore;
  private readonly traceSummaryMaterializationQueue?: TraceSummaryMaterializationQueue;
  private readonly projectActivationStore?: ProjectActivationStore;
  private readonly attachmentExternalizer: TraceAttachmentExternalizer;
  private readonly batchSize: number;
  private readonly lockMs: number;
  private readonly flushMaxRows: number;
  private readonly flushMaxBytes: number;
  private readonly maxBatchBytes: number;
  private readonly maxJobBytes: number;
  private readonly decodeConcurrency: number;
  private readonly now: () => number;
  private readonly onError: (error: unknown, job?: ClaimedIngestJob) => void;
  private readonly onRejectedRecords: (event: IngestWorkerRejectedRecords) => void;
  private readonly onInvalidClaim?: (
    claim: ClaimedIngestJob,
    reason: string,
    nowMs: number,
  ) => Promise<void>;
  private readonly onMetrics?: (metrics: IngestWorkerMetrics) => void;
  private readonly protobufDecoders?: OtlpProtobufDecoders;

  constructor(opts: IngestWorkerOptions) {
    this.telemetryMetering = opts.telemetryMetering;
    this.retentionPolicy = opts.retentionPolicy;
    this.queue = opts.queue;
    this.blobStore = opts.blobStore;
    this.attachmentExternalizer = new TraceAttachmentExternalizer({
      blobStore: opts.blobStore,
      now: opts.now,
    });
    if (opts.traceStore) this.traceStore = opts.traceStore;
    if (opts.logStore) this.logStore = opts.logStore;
    if (opts.metricStore) this.metricStore = opts.metricStore;
    if (opts.traceSummaryMaterializationQueue) {
      this.traceSummaryMaterializationQueue = opts.traceSummaryMaterializationQueue;
    }
    if (opts.projectActivationStore) this.projectActivationStore = opts.projectActivationStore;
    this.batchSize = opts.batchSize ?? DEFAULT_BATCH_SIZE;
    this.lockMs = opts.lockMs ?? DEFAULT_LOCK_MS;
    this.flushMaxRows = opts.flushMaxRows ?? DEFAULT_FLUSH_MAX_ROWS;
    this.flushMaxBytes = opts.flushMaxBytes ?? DEFAULT_FLUSH_MAX_BYTES;
    this.maxBatchBytes = opts.maxBatchBytes ?? DEFAULT_OTLP_MAX_BATCH_BYTES;
    this.maxJobBytes = opts.maxJobBytes ?? this.maxBatchBytes;
    this.decodeConcurrency = Math.max(
      1,
      Math.floor(opts.decodeConcurrency ?? DEFAULT_DECODE_CONCURRENCY),
    );
    this.now = opts.now ?? (() => Date.now());
    this.onError =
      opts.onError ??
      ((error, job) => {
        console.error('[ingest-worker] flush failed', { jobId: job?.id }, error);
      });
    this.onRejectedRecords =
      opts.onRejectedRecords ??
      ((event) => {
        console.warn('[ingest-worker] rejected OTLP records', event);
      });
    if (opts.onInvalidClaim) this.onInvalidClaim = opts.onInvalidClaim;
    if (opts.onMetrics) this.onMetrics = opts.onMetrics;
    if (opts.protobufDecoders) this.protobufDecoders = opts.protobufDecoders;
  }

  /** Claim and process a single batch. Returns counts for instrumentation. */
  async tick(): Promise<IngestTickResult> {
    const tickStart = this.now();
    const claimed = await this.queue.claim({
      max: this.batchSize,
      lockMs: this.lockMs,
      nowMs: tickStart,
    });
    const { valid, oversized } = splitOversizedClaims(claimed, this.maxJobBytes);
    let invalidJobs = 0;
    let invalidBytes = 0;
    for (const claim of oversized) {
      invalidJobs += 1;
      invalidBytes += Math.max(1, claim.sizeBytes);
      await this.deadLetterInvalidClaim(
        claim,
        oversizedPayloadReason(claim.sizeBytes, this.maxJobBytes),
        tickStart,
      );
    }
    await this.ackClaims(oversized);
    if (!this.queue.retainsTerminalStagedPayload) {
      await this.deleteStagedPayloads(oversized);
    }
    const claims = limitClaimsByBytes(valid, this.maxBatchBytes);
    await this.deferClaimsOutsideByteBudget(claims.deferred);
    if (claims.active.length === 0) {
      this.onMetrics?.({
        claimed: invalidJobs,
        succeeded: 0,
        failed: invalidJobs,
        flushDurationMs: 0,
        totalRecords: 0,
        rejectedRecords: 0,
        jobsWithRejectedRecords: 0,
        totalBytes: invalidBytes,
      });
      return { claimed: invalidJobs, succeeded: 0, failed: invalidJobs };
    }

    let totalRecords = 0;
    let rejectedRecords = 0;
    let jobsWithRejectedRecords = 0;
    let totalBytes = 0;
    for (const claim of claims.active) {
      totalBytes += claim.sizeBytes;
    }

    const failedJobIds = new Set<string>();
    const failedReasons = new Map<string, string>();
    const invalidJobIds = new Set<string>();
    let pendingGroup: FlushGroup | undefined;

    // Summary dirty marks are deduplicated across every flush group of the
    // tick: one materialization request per (project, trace, date), with the
    // jobs contributing each project recorded so an enqueue failure nacks them.
    const summaryDirty = new Map<
      string,
      { keys: Set<string>; targets: TraceSummaryMaterializationTarget[]; jobIds: Set<string> }
    >();
    const collectSummaryTargets = (
      group: FlushGroup,
      targets: TraceSummaryMaterializationTarget[],
    ) => {
      if (targets.length === 0 || !this.traceSummaryMaterializationQueue) return;
      let entry = summaryDirty.get(group.projectId);
      if (!entry) {
        entry = { keys: new Set(), targets: [], jobIds: new Set() };
        summaryDirty.set(group.projectId, entry);
      }
      for (const target of targets) {
        const key = `${target.traceId}|${target.eventDate ?? ''}`;
        if (entry.keys.has(key)) continue;
        entry.keys.add(key);
        entry.targets.push(target);
      }
      for (const jobId of group.jobIds) entry.jobIds.add(jobId);
    };

    const flushPendingGroup = async (): Promise<void> => {
      const group = pendingGroup;
      if (!group) return;
      pendingGroup = undefined;
      try {
        const targets = await this.flushGroup(group);
        collectSummaryTargets(group, targets);
      } catch (err) {
        const reason = errorMessage(err);
        for (const jobId of group.jobIds) {
          failedJobIds.add(jobId);
          failedReasons.set(jobId, reason);
        }
        this.onError(err);
      }
    };

    // Fetch and decode every active job with bounded concurrency. Blob IO and
    // projection run ahead of flushing; results are consumed in claim order so
    // flush grouping, idempotent source ranges and append ordering stay
    // deterministic, and store append calls never overlap.
    const decodePool = new BoundedConcurrencyPool(this.decodeConcurrency);
    const decodedClaims = claims.active.map((claim) =>
      decodePool.run(() => this.decodeJobFully(claim)),
    );

    // Extend the claim lease while a long decode/flush tick is still running.
    const leaseRenewal = this.startLeaseRenewal(claims.active);
    try {
      for (let claimIndex = 0; claimIndex < claims.active.length; claimIndex += 1) {
        const claim = claims.active[claimIndex]!;
        try {
          const decoded = await decodedClaims[claimIndex]!;
          const result: DecodedJobStats = { acceptedRecords: 0, rejectedRecords: 0 };
          if (
            pendingGroup &&
            groupKey(pendingGroup, pendingGroup.signal) !== groupKey(claim, claim.signal)
          ) {
            await flushPendingGroup();
          }

          for (const decodedEntry of decoded.entries) {
            const entry = decodedEntry.entry;
            if (!('record' in entry)) {
              result.rejectedRecords += 1;
              result.firstRejected ??= entry;
              continue;
            }
            if (failedJobIds.has(claim.id)) break;

            const estimatedBytes = decodedEntry.estimatedRecordBytes;
            if (
              pendingGroup &&
              wouldExceedFlushLimit(
                pendingGroup,
                estimatedBytes,
                this.flushMaxRows,
                this.flushMaxBytes,
              )
            ) {
              await flushPendingGroup();
            }
            if (failedJobIds.has(claim.id)) break;

            pendingGroup ??= newFlushGroup(claim.organizationId, claim.projectId, claim.signal);
            appendRecord(pendingGroup, entry.record, estimatedBytes, claim, result.acceptedRecords);
            result.acceptedRecords += 1;

            if (this.shouldSplit(pendingGroup)) {
              await flushPendingGroup();
            }
          }
          this.reportRejectedRecords(claim, result);
          totalRecords += result.acceptedRecords;
          rejectedRecords += result.rejectedRecords;
          if (result.rejectedRecords > 0) jobsWithRejectedRecords += 1;
        } catch (err) {
          // Persist prior jobs and any projected prefix before retrying this job.
          // Source ranges make the prefix safe to replay with different chunks.
          await flushPendingGroup();
          if (err instanceof OtlpStreamSizeLimitError) {
            invalidJobIds.add(claim.id);
            failedReasons.set(claim.id, oversizedPayloadReason(err.sizeBytes, err.maxBytes));
            continue;
          }
          failedJobIds.add(claim.id);
          failedReasons.set(claim.id, errorMessage(err));
          this.onError(err, claim);
        }
      }

      await flushPendingGroup();
      await this.enqueueCollectedSummaryMaterialization(summaryDirty, failedJobIds, failedReasons);
    } finally {
      leaseRenewal?.stop();
    }

    let succeeded = 0;
    let failed = invalidJobs;
    const completedClaims: ClaimedIngestJob[] = [];
    const cleanupClaims: ClaimedIngestJob[] = [];
    const retainsTerminalPayload = Boolean(this.queue.retainsTerminalStagedPayload);
    for (const claim of claims.active) {
      if (invalidJobIds.has(claim.id)) {
        failed += 1;
        await this.deadLetterInvalidClaim(
          claim,
          failedReasons.get(claim.id) ?? oversizedPayloadReason(claim.sizeBytes, this.maxJobBytes),
          this.now(),
        );
        completedClaims.push(claim);
        if (!retainsTerminalPayload) cleanupClaims.push(claim);
      } else if (failedJobIds.has(claim.id)) {
        failed += 1;
        await this.queue.nack(claim, {
          error: failedReasons.get(claim.id) ?? 'unknown error',
          nowMs: this.now(),
        });
        if (claim.attempts < claim.maxAttempts) continue;
        if (!retainsTerminalPayload) cleanupClaims.push(claim);
        // Replay-capable sinks keep the terminal blob for manual replay; the
        // sink persists its exhaustion record before the message is acked.
      } else {
        succeeded += 1;
        completedClaims.push(claim);
        cleanupClaims.push(claim);
      }
    }
    await this.ackClaims(completedClaims);
    await this.deleteStagedPayloads(cleanupClaims);

    this.onMetrics?.({
      claimed: claims.active.length + invalidJobs,
      succeeded,
      failed,
      flushDurationMs: this.now() - tickStart,
      totalRecords,
      rejectedRecords,
      jobsWithRejectedRecords,
      totalBytes: totalBytes + invalidBytes,
    });

    return { claimed: claims.active.length + invalidJobs, succeeded, failed };
  }

  private async deferClaimsOutsideByteBudget(claims: readonly ClaimedIngestJob[]): Promise<void> {
    if (claims.length === 0) return;
    const nowMs = this.now();
    for (const claim of claims) {
      await this.queue.defer(claim, { nowMs });
    }
  }

  /**
   * Fetches the staged blob and projects every record. Runs inside the bounded
   * decode pool, concurrently with sibling jobs. Stream errors (missing blob,
   * oversize limit, malformed framing) reject the result and are handled by the
   * sequential claim-order consumer.
   */
  private async decodeJobFully(claim: ClaimedIngestJob): Promise<FullyDecodedJob> {
    const body = await getBlobBodyStream(this.blobStore, claim.blobKey);
    if (body === null) {
      throw new Error(`blob not found: ${claim.blobKey}`);
    }
    const entries: DecodedStreamEntry[] = [];
    if (claim.payloadFormat === 'otlp_http_json_v1') {
      for await (const frame of streamOtlpJsonResourceEnvelopes(
        body,
        claim.signal,
        this.maxJobBytes,
      )) {
        entries.push(...projectFrameEntries(claim.signal, frame.value, frame.sizeBytes));
      }
      return { entries };
    }
    if (claim.payloadFormat === 'otlp_http_protobuf_v1') {
      const deserialize = requireOtlpProtobufDecoder(this.protobufDecoders, claim.signal);
      for await (const frame of streamOtlpProtobufResourceFrames(body, this.maxJobBytes)) {
        const envelope = await deserialize(frame.value);
        entries.push(...projectFrameEntries(claim.signal, envelope, frame.sizeBytes));
      }
      return { entries };
    }
    throw new Error(
      `unsupported ingest job payload: signal=${claim.signal} format=${claim.payloadFormat}`,
    );
  }

  private async deadLetterInvalidClaim(
    claim: ClaimedIngestJob,
    reason: string,
    nowMs: number,
  ): Promise<void> {
    this.onError(new Error(reason), claim);
    if (this.onInvalidClaim) {
      try {
        await this.onInvalidClaim(claim, reason, nowMs);
      } catch (error) {
        this.onError(error, claim);
      }
    }
    await this.queue.deadLetter?.(deadLetterJob(claim, reason, nowMs));
  }

  private async ackClaims(claims: readonly ClaimedIngestJob[]): Promise<void> {
    if (claims.length === 0) return;
    if (this.queue.ackMany) {
      await this.queue.ackMany(claims);
      return;
    }
    for (const claim of claims) await this.queue.ack(claim);
  }

  private async deleteStagedPayloads(claims: readonly ClaimedIngestJob[]): Promise<void> {
    const uniqueClaims = [...new Map(claims.map((claim) => [claim.blobKey, claim])).values()];
    if (uniqueClaims.length === 0) return;
    if (this.blobStore.deleteMany) {
      try {
        await this.blobStore.deleteMany(uniqueClaims.map((claim) => claim.blobKey));
      } catch (err) {
        this.onError(err, uniqueClaims[0]);
      }
      return;
    }
    if (!this.blobStore.delete) return;
    for (const claim of uniqueClaims) {
      try {
        await this.blobStore.delete(claim.blobKey);
      } catch (err) {
        this.onError(err, claim);
      }
    }
  }

  private reportRejectedRecords(claim: ClaimedIngestJob, decoded: DecodedJobStats): void {
    if (decoded.rejectedRecords === 0) return;
    const first = decoded.firstRejected ?? { index: -1, reason: 'unknown validation error' };
    this.onRejectedRecords({
      jobId: claim.id,
      organizationId: claim.organizationId,
      projectId: claim.projectId,
      signal: claim.signal,
      payloadFormat: claim.payloadFormat,
      blobKey: claim.blobKey,
      acceptedRecords: decoded.acceptedRecords,
      rejectedRecords: decoded.rejectedRecords,
      firstRejectedIndex: first.index,
      firstRejectedReason: truncateReason(first.reason),
    });
  }

  private shouldSplit(group: FlushGroup): boolean {
    return group.records.length >= this.flushMaxRows || group.bytes >= this.flushMaxBytes;
  }

  /**
   * Whole-day retention window to grant on the storage meter for this signal,
   * resolved through the same neutral policy the retention maintenance job
   * uses. An indefinite window (community default) or an absent policy grants
   * no storage byte-days.
   */
  private storageRetentionDays(signal: IngestSignal, organizationId: string): number | null {
    const windowMs = resolveTelemetryRetentionWindowMs(this.retentionPolicy, {
      organizationId,
      category: signal === 'traces' ? 'spans' : signal,
      nowMs: this.now(),
    });
    if (windowMs === undefined) return null;
    return Math.floor(windowMs / MS_PER_DAY);
  }

  private async flushGroup(group: FlushGroup): Promise<TraceSummaryMaterializationTarget[]> {
    if (group.records.length === 0) return [];
    const retentionDays = this.storageRetentionDays(group.signal, group.organizationId);
    if (group.signal === 'traces') {
      if (!this.traceStore) {
        throw new Error('traces job claimed but no TraceStore is wired');
      }
      const records: PreparedSpanWrite[] = [];
      for (const batch of chunks(group.records as OTelSpan[], TRACE_EXTERNALIZATION_BATCH_SIZE)) {
        const externalized = (
          await Promise.all(
            batch.map(
              (span) =>
                this.attachmentExternalizer.externalizeSpan(
                  group.projectId,
                  span,
                ) as Promise<OTelSpan>,
            ),
          )
        ).map(prepareNormalizedTelemetrySpanForWrite);
        records.push(...externalized);
      }
      const targets = summaryMaterializationTargetsFromWrites(records);
      const appendOptions = appendOptionsForGroup(group);
      await this.traceStore.appendSpans(group.projectId, records, appendOptions);
      const outcome = await this.telemetryMetering?.recordSpans({
        producer: 'otlp_ingest',
        organizationId: group.organizationId,
        projectId: group.projectId,
        spans: records.map((record) => record.enrichedSpan),
        recordAcceptedAt: group.recordAcceptedAt,
        retentionDays,
      });
      this.consumeFactOutcome(group, outcome);
      await this.runPostAppendTask(() =>
        this.projectActivationStore?.markProjectActivated({
          projectId: group.projectId,
          activatedAt: this.now(),
        }),
      );
      // Dirty marks are coalesced tick-wide after every group flushes, so a hot
      // trace enqueued across several groups produces one materialization job.
      return targets;
    }
    if (group.signal === 'logs') {
      if (!this.logStore) {
        throw new Error('logs job claimed but no LogStore is wired');
      }
      await this.logStore.appendLogs(
        group.projectId,
        group.records as OTelLogRecord[],
        appendOptionsForGroup(group),
      );
      const outcome = await this.telemetryMetering?.recordBatch({
        producer: 'otlp_ingest',
        organizationId: group.organizationId,
        projectId: group.projectId,
        signal: group.signal,
        sources: group.sources,
        recordAcceptedAt: group.recordAcceptedAt,
        retentionDays,
        recordLogicalBytes: group.records.map((record) => logicalStoredByteLength(record)),
      });
      this.consumeFactOutcome(group, outcome);
      return [];
    }
    if (group.signal === 'metrics') {
      if (!this.metricStore) {
        throw new Error('metrics job claimed but no MetricStore is wired');
      }
      await this.metricStore.appendMetrics(
        group.projectId,
        group.records as OTelMetricPoint[],
        appendOptionsForGroup(group),
      );
      const outcome2 = await this.telemetryMetering?.recordBatch({
        producer: 'otlp_ingest',
        organizationId: group.organizationId,
        projectId: group.projectId,
        signal: group.signal,
        sources: group.sources,
        recordAcceptedAt: group.recordAcceptedAt,
        retentionDays,
        recordLogicalBytes: group.records.map((record) => logicalStoredByteLength(record)),
      });
      this.consumeFactOutcome(group, outcome2);
      return [];
    }
    throw new Error(`unknown ingest signal: ${group.signal as string}`);
  }

  /**
   * One dirty-mark request per project for every trace touched by the tick,
   * deduplicated across flush groups. A failure fails every contributing job —
   * spans are already persisted, and the replay is idempotent, so nacking only
   * re-runs the dirty mark and the append.
   */
  private async enqueueCollectedSummaryMaterialization(
    summaryDirty: Map<
      string,
      { targets: TraceSummaryMaterializationTarget[]; jobIds: Set<string> }
    >,
    failedJobIds: Set<string>,
    failedReasons: Map<string, string>,
  ): Promise<void> {
    const queue = this.traceSummaryMaterializationQueue;
    if (!queue || summaryDirty.size === 0) return;
    await Promise.all(
      [...summaryDirty.entries()].map(async ([projectId, entry]) => {
        try {
          await queue.requestTraceSummaryMaterialization(projectId, entry.targets);
        } catch (err) {
          const reason = errorMessage(err);
          for (const jobId of entry.jobIds) {
            failedJobIds.add(jobId);
            failedReasons.set(jobId, reason);
          }
          this.onError(err);
        }
      }),
    );
  }

  /**
   * Keeps claim leases alive while a tick runs longer than lockMs. Renewal
   * starts at lockMs/2 and repeats. Runtimes whose queue has no lease (the
   * Cloudflare Queue consumer) omit `renew`, so this is a no-op there.
   */
  private startLeaseRenewal(claims: readonly ClaimedIngestJob[]): { stop(): void } | undefined {
    const renew = this.queue.renew;
    if (!renew || claims.length === 0) return undefined;
    let stopped = false;
    let failureReported = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const intervalMs = Math.max(1, Math.floor(this.lockMs / 2));
    const runRenewal = async (): Promise<void> => {
      if (stopped) return;
      try {
        await renew.call(this.queue, claims, { lockMs: this.lockMs, nowMs: this.now() });
      } catch (error) {
        // The lease may expire and cause an at-least-once redelivery; idempotent
        // append keys make that safe. Report once so it stays observable.
        if (!failureReported) {
          failureReported = true;
          this.onError(new Error(`ingest claim lease renewal failed: ${errorMessage(error)}`));
        }
      }
      if (!stopped) {
        timer = setTimeout(() => void runRenewal(), intervalMs);
        timer.unref?.();
      }
    };
    timer = setTimeout(() => void runRenewal(), intervalMs);
    timer.unref?.();
    return {
      stop() {
        stopped = true;
        if (timer) clearTimeout(timer);
      },
    };
  }

  /**
   * Terminal billing outcomes are NOT errors: the data is persisted and the job
   * is acked. We surface rejected/exhausted through the existing error sink as a
   * warning so the operator sees the quota/refusal without nacking into a retry
   * loop. A transient debit failure already threw out of recordBatch, so it is
   * handled by the normal flush-failure path.
   */
  private consumeFactOutcome(group: FlushGroup, outcome: TelemetryFactOutcome | undefined): void {
    if (!outcome || outcome.status === 'accepted') return;
    this.onError(
      new Error(
        `telemetry fact ${outcome.status} for ${group.organizationId}/${group.projectId} ${group.signal}: ${outcome.reason}`,
      ),
    );
  }

  private async runPostAppendTask(action: () => Promise<void> | void | undefined): Promise<void> {
    try {
      await action();
    } catch (err) {
      this.onError(err);
    }
  }
}

function groupKey(
  scope: Pick<ClaimedIngestJob, 'organizationId' | 'projectId'>,
  signal: IngestSignal,
): string {
  return `${scope.organizationId}|${scope.projectId}|${signal}`;
}

function newFlushGroup(
  organizationId: string,
  projectId: string,
  signal: IngestSignal,
): FlushGroup {
  return {
    organizationId,
    projectId,
    signal,
    records: [],
    recordAcceptedAt: [],
    bytes: 0,
    sources: [],
    jobIds: new Set<string>(),
  };
}

function wouldExceedFlushLimit(
  group: FlushGroup,
  recordBytes: number,
  maxRows: number,
  maxBytes: number,
): boolean {
  if (group.records.length === 0) return false;
  return group.records.length + 1 > maxRows || group.bytes + recordBytes > maxBytes;
}

function appendRecord(
  group: FlushGroup,
  record: unknown,
  estimatedBytes: number,
  claim: ClaimedIngestJob,
  recordIndex: number,
): void {
  group.records.push(record);
  group.recordAcceptedAt.push(claim.createdAtMs);
  group.bytes += estimatedBytes;
  group.jobIds.add(claim.id);
  appendSourceRecord(group.sources, claim, recordIndex);
}

function appendSourceRecord(
  sources: TelemetryAppendSource[],
  claim: ClaimedIngestJob,
  recordIndex: number,
): void {
  const last = sources.at(-1);
  if (
    last &&
    last.jobId === claim.id &&
    last.idempotencyKey === claim.idempotencyKey &&
    last.firstRecordIndex + last.recordCount === recordIndex
  ) {
    sources[sources.length - 1] = { ...last, recordCount: last.recordCount + 1 };
    return;
  }
  sources.push({
    jobId: claim.id,
    idempotencyKey: claim.idempotencyKey,
    firstRecordIndex: recordIndex,
    recordCount: 1,
  });
}

function appendOptionsForGroup(group: FlushGroup): TelemetryAppendOptions | undefined {
  return group.sources.length === 0 ? undefined : { sources: group.sources };
}

function splitOversizedClaims(
  claims: ClaimedIngestJob[],
  maxJobBytes: number,
): { valid: ClaimedIngestJob[]; oversized: ClaimedIngestJob[] } {
  const maxBytes = normalizedByteCap(maxJobBytes);
  const valid: ClaimedIngestJob[] = [];
  const oversized: ClaimedIngestJob[] = [];
  for (const claim of claims) {
    if (Math.max(1, claim.sizeBytes) > maxBytes) {
      oversized.push(claim);
    } else {
      valid.push(claim);
    }
  }
  return { valid, oversized };
}

function limitClaimsByBytes(
  claims: ClaimedIngestJob[],
  maxBatchBytes: number,
): { active: ClaimedIngestJob[]; deferred: ClaimedIngestJob[] } {
  const maxBytes = normalizedByteCap(maxBatchBytes);
  const active: ClaimedIngestJob[] = [];
  const deferred: ClaimedIngestJob[] = [];
  let bytes = 0;
  for (const claim of claims) {
    const sizeBytes = Math.max(1, claim.sizeBytes);
    if (active.length > 0 && bytes + sizeBytes > maxBytes) {
      deferred.push(claim);
      continue;
    }
    active.push(claim);
    bytes += sizeBytes;
  }
  return { active, deferred };
}

function normalizedByteCap(bytes: number): number {
  return Math.max(1, Math.floor(bytes));
}

function oversizedPayloadReason(sizeBytes: number, maxJobBytes: number): string {
  return `ingest job payload exceeds max job byte cap (${Math.max(1, sizeBytes)} > ${normalizedByteCap(
    maxJobBytes,
  )} bytes)`;
}

function deadLetterJob(
  claim: ClaimedIngestJob,
  error: string,
  deadLetteredAtMs: number,
): IngestDeadLetterJob {
  const { receipt: _receipt, attempts, maxAttempts: _maxAttempts, ...job } = claim;
  return { ...job, error, attempts, deadLetteredAtMs };
}

/**
 * Projects one resource frame exactly once: entries are materialized as the
 * single traversal, and the frame's byte estimate is split across their count.
 */
function projectFrameEntries(
  signal: IngestSignal,
  envelope: unknown,
  frameBytes: number,
): DecodedStreamEntry[] {
  const entries = [...decodedJobEntries(signal, envelope)];
  const estimatedRecordBytes = Math.max(1, Math.ceil(frameBytes / Math.max(1, entries.length)));
  return entries.map((entry) => ({ entry, estimatedRecordBytes }));
}

function* decodedJobEntries(signal: IngestSignal, envelope: unknown): Generator<DecodedJobEntry> {
  if (signal === 'traces') {
    yield* iterateOtlpJson(envelope);
    return;
  }
  if (signal === 'logs') {
    yield* iterateOtlpLogsJson(envelope);
    return;
  }
  yield* iterateOtlpMetricsJson(envelope);
}

function summaryMaterializationTargetsFromWrites(
  records: readonly PreparedSpanWrite[],
): TraceSummaryMaterializationTarget[] {
  const seen = new Set<string>();
  const out: TraceSummaryMaterializationTarget[] = [];
  for (const record of records) {
    const traceId = record.enrichedSpan.trace_id;
    if (!traceId) continue;
    const eventDate = eventDateFromMs(record.enrichedSpan.start_ms);
    const key = `${traceId}|${eventDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ traceId, eventDate });
  }
  return out;
}

function* chunks<T>(items: readonly T[], size: number): Generator<readonly T[]> {
  const chunkSize = Math.max(1, Math.floor(size));
  for (let offset = 0; offset < items.length; offset += chunkSize) {
    yield items.slice(offset, offset + chunkSize);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Bounded-promise pool for the decode stage: at most `limit` blob fetch/decode
 * tasks run at once, but tasks are scheduled eagerly in claim order so later
 * jobs prefetch while earlier ones flush. Tasks never share mutable state —
 * ordering is reconstructed by the sequential consumer.
 */
class BoundedConcurrencyPool {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  run<T>(task: () => Promise<T>): Promise<T> {
    return this.acquire()
      .then(task)
      .finally(() => this.release());
  }

  private async acquire(): Promise<void> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
    this.active += 1;
  }

  private release(): void {
    this.active -= 1;
    this.waiters.shift()?.();
  }
}

function truncateReason(reason: string): string {
  return reason.length <= 500 ? reason : `${reason.slice(0, 497)}...`;
}
