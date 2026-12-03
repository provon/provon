/**
 * Operator replay core for queue exhaustion manifests.
 *
 * Cloudflare queue messages that exhaust application retries land in the R2
 * exhaustion manifest store; a deployed DLQ binding only mirrors a notification.
 * This module validates a manifest against its preserved raw blob, rebuilds the
 * original producer message, and enqueues it through an injected sink. It never
 * calls a Cloudflare binding directly: tests, the CLI mirror and the Worker HTTP
 * handler supply the reader/blob/sink adapters.
 *
 * Default mode is preview: records are validated and planned but not sent.
 * `apply` sends only records that pass hash and poison checks. Poison records
 * (already replayed past the safety cap) are skipped unless an operator passes
 * `force`; invalid-ingest records are quarantined and never auto-enqueued; the
 * manifest is never auto-deleted.
 */
import type { IngestJob, IngestSignal } from '@provon/observability/ingest/queue';
import type { GatewayTelemetryQueueMessage } from '@provon/gateway/telemetry/queue';
import { stableBlobFingerprint } from '@provon/observability/blob-fingerprint';
import { fingerprintGatewayTelemetryStagedPayload } from '@provon/gateway/telemetry/queue-ids';

export type ExhaustionRole =
  | 'ingest'
  | 'gateway-telemetry'
  | 'telemetry-summary'
  | 'invalid-ingest';

/** Summary materialization producer message rebuilt for replay. */
export interface ReplaySummaryMessage {
  kind: 'telemetry.summary_materialization';
  projectId: string;
  traceIds: readonly string[];
  eventDate?: string;
  createdAtMs: number;
}

/** Maximum automatic replay enqueues per manifest before manual review. */
export const MAX_REPLAY_ENQUEUES = 3;

export interface ExhaustionReplayBlobRef {
  readonly key: string;
  readonly sizeBytes: number;
  readonly payloadContentHash: string;
}

export interface ExhaustionReplayState {
  readonly enqueues: number;
  readonly lastReplayedAtMs?: number;
  readonly confirmedClearedAtMs?: number;
  readonly inflightAfterSend?: boolean;
}

/** Structural mirror of the Worker manifest record; validated at runtime. */
export interface ExhaustionReplayRecord {
  readonly kind: 'queue.exhaustion.manifest';
  readonly role: ExhaustionRole;
  readonly messageId: string;
  readonly classification?: 'terminal_failure' | 'invalid_rejected';
  readonly error: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly deadLetteredAtMs: number;
  readonly blob?: ExhaustionReplayBlobRef;
  readonly replay: ExhaustionReplayState;
  readonly source: Record<string, unknown>;
}

export interface ReplayManifestEntry {
  readonly manifestKey: string;
  readonly record: ExhaustionReplayRecord;
}

export interface ExhaustionReplayBlobReader {
  read(blobKey: string): Promise<Uint8Array | null>;
}

export interface ExhaustionReplayQueueSink {
  sendIngest(job: IngestJob): Promise<void>;
  sendGateway(message: GatewayTelemetryQueueMessage): Promise<void>;
  sendSummary(message: ReplaySummaryMessage): Promise<void>;
}

export interface ExhaustionReplayRecordStore {
  list(): Promise<ReplayManifestEntry[]>;
  update(manifestKey: string, record: ExhaustionReplayRecord): Promise<void>;
}

export type ReplayDecision =
  | { readonly action: 'send'; readonly reason: string }
  | { readonly action: 'skip-poison'; readonly reason: string }
  | { readonly action: 'invalid'; readonly reason: string };

export type ReplayPayload = IngestJob | GatewayTelemetryQueueMessage | ReplaySummaryMessage;

export interface ReplayPlanEntry {
  readonly entry: ReplayManifestEntry;
  readonly decision: ReplayDecision;
  readonly payload?: ReplayPayload;
}

export interface ReplayRunSummary {
  readonly planned: number;
  readonly sent: number;
  readonly skippedPoison: number;
  readonly invalid: number;
  /**
   * Queue sends reported by the sink but the manifest state update failed.
   * At-least-once delivery relies on producer idempotency keys; these records
   * need operator reconciliation rather than blind resend.
   */
  readonly stateUpdateFailures: number;
  readonly applied: boolean;
  readonly entries: readonly ReplayPlanEntry[];
}

export interface ReplayRunOptions {
  readonly apply?: boolean;
  readonly force?: boolean;
  readonly role?: ExhaustionRole;
  readonly messageId?: string;
  readonly now?: () => number;
}

export class ExhaustionReplayError extends Error {
  constructor(
    readonly messageId: string,
    readonly reason: string,
  ) {
    super(`exhaustion replay rejected ${messageId}: ${reason}`);
    this.name = 'ExhaustionReplayError';
  }
}

function expectedPayloadHash(role: ExhaustionRole, bytes: Uint8Array): string {
  return role === 'ingest'
    ? stableBlobFingerprint(bytes)
    : fingerprintGatewayTelemetryStagedPayload(bytes);
}

/**
 * Validate shape, size and content hash. Invalid-ingest records are quarantined
 * evidence and are never auto-enqueued. Throws {@link ExhaustionReplayError}
 * for any mismatch so a corrupted or tampered record cannot be re-enqueued.
 */
function assertReplayable(
  entry: ReplayManifestEntry,
  blob: Uint8Array | null,
  force: boolean,
): asserts entry {
  const record = entry.record;
  if (record.kind !== 'queue.exhaustion.manifest') {
    throw new ExhaustionReplayError(record.messageId, `unexpected kind ${record.kind}`);
  }
  if (record.role === 'invalid-ingest' || record.classification === 'invalid_rejected') {
    throw new ExhaustionReplayError(
      record.messageId,
      'invalid claim is quarantined; not auto-replayed',
    );
  }
  if (
    record.role !== 'ingest' &&
    record.role !== 'gateway-telemetry' &&
    record.role !== 'telemetry-summary'
  ) {
    throw new ExhaustionReplayError(record.messageId, `unsupported role ${record.role}`);
  }
  if (record.blob) {
    if (blob === null) {
      throw new ExhaustionReplayError(record.messageId, `blob missing: ${record.blob.key}`);
    }
    if (blob.byteLength !== record.blob.sizeBytes) {
      throw new ExhaustionReplayError(
        record.messageId,
        `size mismatch: manifest=${record.blob.sizeBytes} blob=${blob.byteLength}`,
      );
    }
    const actualHash = expectedPayloadHash(record.role, blob);
    if (actualHash !== record.blob.payloadContentHash) {
      throw new ExhaustionReplayError(
        record.messageId,
        `hash mismatch: manifest=${record.blob.payloadContentHash} blob=${actualHash}`,
      );
    }
  }
  if (record.replay.enqueues >= MAX_REPLAY_ENQUEUES && !force) {
    throw new ExhaustionReplayError(
      record.messageId,
      `poison guard: already replayed ${record.replay.enqueues} times`,
    );
  }
}

/** Rebuild the producer message without the terminal bookkeeping fields. */
function buildReplayPayload(record: ExhaustionReplayRecord): ReplayPayload {
  if (record.role === 'ingest') return rebuildIngestJob(record.source);
  if (record.role === 'telemetry-summary') return rebuildSummaryMessage(record.source);
  return rebuildGatewayMessage(record.source);
}

export async function planReplay(
  entries: readonly ReplayManifestEntry[],
  blobs: ExhaustionReplayBlobReader,
  options: Pick<ReplayRunOptions, 'force' | 'role' | 'messageId'>,
): Promise<ReplayPlanEntry[]> {
  const plans: ReplayPlanEntry[] = [];
  for (const entry of entries) {
    const record = entry.record;
    if (options.role && record.role !== options.role) continue;
    if (options.messageId && record.messageId !== options.messageId) continue;
    try {
      const blob = record.blob ? await blobs.read(record.blob.key) : null;
      assertReplayable(entry, blob, Boolean(options.force));
      plans.push({
        entry,
        decision: { action: 'send', reason: 'validated against preserved evidence' },
        payload: buildReplayPayload(record),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const action: ReplayDecision['action'] =
        error instanceof ExhaustionReplayError && reason.includes('poison guard')
          ? 'skip-poison'
          : 'invalid';
      plans.push({ entry, decision: { action, reason } });
    }
  }
  return plans;
}

export async function runReplay(
  store: ExhaustionReplayRecordStore,
  blobs: ExhaustionReplayBlobReader,
  sink: ExhaustionReplayQueueSink,
  options: ReplayRunOptions = {},
): Promise<ReplayRunSummary> {
  const entries = mergeDuplicateManifestEntries(await store.list());
  const plans = await planReplay(entries, blobs, options);
  const now = options.now ?? (() => Date.now());
  let sent = 0;
  let skippedPoison = 0;
  let invalid = 0;
  let stateUpdateFailures = 0;

  for (const plan of plans) {
    if (plan.decision.action === 'skip-poison') {
      skippedPoison += 1;
      continue;
    }
    if (plan.decision.action === 'invalid') {
      invalid += 1;
      continue;
    }
    if (!options.apply) continue;
    if (!plan.payload) throw new ExhaustionReplayError(plan.entry.record.messageId, 'no payload');
    await sendReplayPayload(sink, plan.entry.record.role, plan.payload);
    sent += 1;
    // At-least-once send succeeded before state accounting. Producer-side
    // idempotency keys (ingest idempotencyKey; gateway traceKey; summary
    // projectId+traceIds) suppress duplicate facts if this update is lost.
    const updated: ExhaustionReplayRecord = {
      ...plan.entry.record,
      replay: {
        ...plan.entry.record.replay,
        enqueues: plan.entry.record.replay.enqueues + 1,
        lastReplayedAtMs: now(),
        inflightAfterSend: false,
      },
    };
    try {
      await store.update(plan.entry.manifestKey, updated);
    } catch (updateError) {
      stateUpdateFailures += 1;
      await store
        .update(plan.entry.manifestKey, {
          ...updated,
          replay: { ...updated.replay, inflightAfterSend: true },
        })
        .catch(() => undefined);
      console.warn('[queue-exhaustion-replay] send succeeded but state update failed', {
        messageId: plan.entry.record.messageId,
        error: updateError instanceof Error ? updateError.message : String(updateError),
      });
    }
  }

  return {
    planned: plans.length,
    sent,
    skippedPoison,
    invalid,
    stateUpdateFailures,
    applied: Boolean(options.apply),
    entries: plans,
  };
}

async function sendReplayPayload(
  sink: ExhaustionReplayQueueSink,
  role: ExhaustionRole,
  payload: ReplayPayload,
): Promise<void> {
  if (role === 'ingest') {
    await sink.sendIngest(payload as IngestJob);
  } else if (role === 'telemetry-summary') {
    await sink.sendSummary(payload as ReplaySummaryMessage);
  } else {
    await sink.sendGateway(payload as GatewayTelemetryQueueMessage);
  }
}

/**
 * Keep one planning entry per physical message id even if legacy date-keyed
 * copies coexist; the poison guard therefore counts deliveries across copies.
 */
function mergeDuplicateManifestEntries(
  entries: readonly ReplayManifestEntry[],
): ReplayManifestEntry[] {
  const byMessageId = new Map<string, ReplayManifestEntry>();
  for (const entry of entries) {
    const existing = byMessageId.get(entry.record.messageId);
    if (!existing) {
      byMessageId.set(entry.record.messageId, entry);
      continue;
    }
    // Legacy date-keyed copies can each carry their own send accounting; sum
    // them so the poison guard cannot be bypassed by splitting copies.
    const mergedEnqueues = existing.record.replay.enqueues + entry.record.replay.enqueues;
    const merged = {
      entry: {
        ...entry,
        record: {
          ...entry.record,
          replay: {
            ...entry.record.replay,
            enqueues: mergedEnqueues,
            lastReplayedAtMs:
              (existing.record.replay.lastReplayedAtMs ?? 0) >
              (entry.record.replay.lastReplayedAtMs ?? 0)
                ? existing.record.replay.lastReplayedAtMs
                : entry.record.replay.lastReplayedAtMs,
          },
        },
      },
    };
    byMessageId.set(entry.record.messageId, merged.entry);
  }
  return [...byMessageId.values()];
}

function rebuildIngestJob(source: Record<string, unknown>): IngestJob {
  const required = [
    'id',
    'organizationId',
    'projectId',
    'signal',
    'payloadFormat',
    'contentType',
    'blobKey',
    'payloadContentHash',
    'idempotencyKey',
    'sizeBytes',
    'createdAtMs',
  ] as const;
  for (const field of required) {
    if (source[field] === undefined || source[field] === null) {
      throw new ExhaustionReplayError(
        String(source.id ?? 'unknown'),
        `missing ingest field ${field}`,
      );
    }
  }
  const signal = source.signal;
  if (signal !== 'traces' && signal !== 'logs' && signal !== 'metrics') {
    throw new ExhaustionReplayError(
      String(source.id),
      `unsupported ingest signal ${String(signal)}`,
    );
  }
  const payloadFormat = source.payloadFormat;
  if (payloadFormat !== 'otlp_http_json_v1' && payloadFormat !== 'otlp_http_protobuf_v1') {
    throw new ExhaustionReplayError(
      String(source.id),
      `unsupported payload format ${String(payloadFormat)}`,
    );
  }
  return {
    id: String(source.id),
    organizationId: String(source.organizationId),
    projectId: String(source.projectId),
    signal: signal as IngestSignal,
    payloadFormat,
    contentType: String(source.contentType),
    ...(source.contentEncoding
      ? { contentEncoding: source.contentEncoding as IngestJob['contentEncoding'] }
      : {}),
    blobKey: String(source.blobKey),
    payloadContentHash: String(source.payloadContentHash),
    idempotencyKey: String(source.idempotencyKey),
    sizeBytes: Number(source.sizeBytes),
    createdAtMs: Number(source.createdAtMs),
  };
}

function rebuildSummaryMessage(source: Record<string, unknown>): ReplaySummaryMessage {
  if (typeof source.projectId !== 'string' || !Array.isArray(source.traceIds)) {
    throw new ExhaustionReplayError(
      String(source.sourceMessageId ?? 'unknown'),
      'missing summary fields',
    );
  }
  return {
    kind: 'telemetry.summary_materialization',
    projectId: source.projectId,
    traceIds: source.traceIds.filter((id): id is string => typeof id === 'string'),
    ...(typeof source.eventDate === 'string' ? { eventDate: source.eventDate } : {}),
    createdAtMs: typeof source.createdAtMs === 'number' ? source.createdAtMs : Date.now(),
  };
}

function rebuildGatewayMessage(source: Record<string, unknown>): GatewayTelemetryQueueMessage {
  const staging = source.staging;
  if (!staging || typeof staging !== 'object') {
    throw new ExhaustionReplayError(String(source.traceId ?? 'unknown'), 'missing staging block');
  }
  const message = source as unknown as GatewayTelemetryQueueMessage;
  if (message.kind !== 'gateway.telemetry.write') {
    throw new ExhaustionReplayError(
      message.traceId,
      `unexpected gateway message kind ${message.kind}`,
    );
  }
  return message;
}
