import type { BlobBody, BlobStore } from '@provon/observability/blob-store';
import { jsonBlobBody } from '@provon/observability/blob-body';
import { encodePathPart } from '@provon/observability/blob-keys';
import type { IngestDeadLetterJob } from '@provon/observability/ingest/queue';
import type { GatewayTelemetryQueueMessage } from '@provon/gateway/telemetry/queue';
import type { CloudflareTraceSummaryMaterializationDeadLetterRecord } from '../../platform/queues/trace-summary-materialization-queue.js';

/**
 * Durable, replayable record for a queue message that exhausted its retries or
 * was rejected as invalid.
 *
 * The manifest is the single durable source of truth; an optional deployed DLQ
 * binding is only a notification side channel. Ingest and gateway records keep
 * a copied raw blob; summary materialization records carry only the trace-id
 * payload, so their blob reference stays absent. Invalid ingest records are
 * quarantined for inspection and are never auto-enqueued by replay.
 *
 * Keys are stable on role + physical Cloudflare message id (not a wall-clock
 * timestamp), so a redelivery after a partial ack overwrites the same record
 * and preserves accumulated replay state.
 */
export type QueueExhaustionRole =
  | 'ingest'
  | 'gateway-telemetry'
  | 'telemetry-summary'
  | 'invalid-ingest';

export type QueueExhaustionClassification = 'terminal_failure' | 'invalid_rejected';

export interface QueueExhaustionBlobRef {
  /** Key holding a copy of the raw payload, outside the staging TTL prefixes. */
  key: string;
  sizeBytes: number;
  /** Content fingerprint taken from the original producer contract. */
  payloadContentHash: string;
}

export interface QueueExhaustionReplayState {
  /** Number of times the replay tool has re-enqueued this record. */
  enqueues: number;
  lastReplayedAtMs?: number;
  /** Set after an operator confirms the replayed message landed successfully. */
  confirmedClearedAtMs?: number;
  /**
   * Set when a queue send succeeded but the manifest state update failed. The
   * source producer idempotency key prevents duplicate billing/records; the
   * flag marks the record for operator reconciliation instead of silent loss.
   */
  inflightAfterSend?: boolean;
}

export type QueueExhaustionSource =
  | IngestDeadLetterJob
  | GatewayTelemetryQueueMessage
  | CloudflareTraceSummaryMaterializationDeadLetterRecord;

export interface QueueExhaustionManifestRecord {
  readonly kind: 'queue.exhaustion.manifest';
  readonly role: QueueExhaustionRole;
  readonly messageId: string;
  readonly classification: QueueExhaustionClassification;
  readonly error: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly deadLetteredAtMs: number;
  readonly blob?: QueueExhaustionBlobRef;
  readonly replay: QueueExhaustionReplayState;
  readonly source: QueueExhaustionSource;
}

export interface QueueExhaustionManifestPutInput {
  readonly role: QueueExhaustionRole;
  readonly messageId: string;
  readonly classification?: QueueExhaustionClassification;
  readonly error: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly deadLetteredAtMs: number;
  readonly blob?: QueueExhaustionBlobRef & {
    /** Recompute the fingerprint from copied bytes before trusting the producer value. */
    readonly verifyFingerprint?: (body: BlobBody) => string;
  };
  readonly source: QueueExhaustionSource;
}

const MANIFEST_PREFIX = 'queue-exhaustion/manifests/';
const BLOB_PREFIX = 'queue-exhaustion/blobs/';

export function queueExhaustionManifestKey(input: {
  role: QueueExhaustionRole;
  messageId: string;
}): string {
  return `${MANIFEST_PREFIX}${encodePathPart(input.role)}/${encodePathPart(input.messageId)}.json`;
}

function queueExhaustionCopyBlobKey(input: {
  role: QueueExhaustionRole;
  messageId: string;
}): string {
  return `${BLOB_PREFIX}${encodePathPart(input.role)}/${encodePathPart(input.messageId)}.bin`;
}

export type QueueExhaustionManifestStore = CloudflareQueueExhaustionManifestStore;

export class CloudflareQueueExhaustionManifestStore {
  constructor(private readonly blobStore: BlobStore) {}

  /**
   * Persist the manifest first; when a raw blob reference exists, copy it out of
   * its staging prefix and verify size/fingerprint before writing the manifest.
   * Throws when the referenced blob is missing or mismatched; callers must keep
   * the source message unacked when this rejects. Summary records carry no blob
   * and only write the JSON manifest. Existing replay counters are preserved on
   * redelivery overwrite.
   */
  async persistRecord(
    input: QueueExhaustionManifestPutInput,
  ): Promise<QueueExhaustionManifestRecord> {
    const manifestKey = queueExhaustionManifestKey(input);
    const existing = await this.readManifest(manifestKey);

    let copiedBlob: QueueExhaustionBlobRef | undefined;
    if (input.blob) {
      const copiedKey = queueExhaustionCopyBlobKey(input);
      const originalBody = await this.blobStore.get(input.blob.key);
      if (originalBody === null) {
        throw new Error(
          `Exhaustion source blob missing before manifest write: ${input.role} ${input.messageId}`,
        );
      }
      const actualSizeBytes = blobBodySize(originalBody);
      let actualHash = input.blob.payloadContentHash;
      if (input.blob.verifyFingerprint) {
        // Replayable terminal evidence must match the producer contract before it
        // can be re-enqueued. Quarantine records omit the verifier so malformed
        // bodies are preserved as inspection evidence rather than discarded.
        if (actualSizeBytes !== input.blob.sizeBytes) {
          throw new Error(
            `Exhaustion blob size mismatch before manifest write: ${input.role} ${input.messageId}`,
          );
        }
        actualHash = input.blob.verifyFingerprint(originalBody);
        if (actualHash !== input.blob.payloadContentHash) {
          throw new Error(
            `Exhaustion blob fingerprint mismatch before manifest write: ${input.role} ${input.messageId}`,
          );
        }
      }
      await this.blobStore.put({ key: copiedKey, body: originalBody });
      copiedBlob = {
        key: copiedKey,
        sizeBytes: actualSizeBytes,
        payloadContentHash: actualHash,
      };
    }

    const record: QueueExhaustionManifestRecord = {
      kind: 'queue.exhaustion.manifest',
      role: input.role,
      messageId: input.messageId,
      classification: input.classification ?? 'terminal_failure',
      error: input.error,
      attempts: input.attempts,
      maxAttempts: input.maxAttempts,
      deadLetteredAtMs: input.deadLetteredAtMs,
      ...(copiedBlob ? { blob: copiedBlob } : {}),
      replay: existing?.replay ?? { enqueues: 0 },
      source: input.source,
    };
    await this.blobStore.put({ key: manifestKey, body: jsonBlobBody(record) });
    return record;
  }

  async readManifest(key: string): Promise<QueueExhaustionManifestRecord | null> {
    const body = await this.blobStore.get(key);
    if (body === null) return null;
    return JSON.parse(
      typeof body === 'string' ? body : new TextDecoder().decode(body),
    ) as QueueExhaustionManifestRecord;
  }

  async writeManifest(record: QueueExhaustionManifestRecord): Promise<void> {
    await this.blobStore.put({
      key: queueExhaustionManifestKey(record),
      body: jsonBlobBody(record),
    });
  }

  /** Remove the manifest and cascade-delete its copied blob reference. */
  async removeManifest(key: string): Promise<void> {
    const record = await this.readManifest(key);
    await this.blobStore.delete?.(key);
    if (record?.blob?.key) await this.blobStore.delete?.(record.blob.key);
  }

  async listManifestKeys(role?: QueueExhaustionRole): Promise<string[]> {
    if (!this.blobStore.listPrefix) return [];
    const prefix = role ? `${MANIFEST_PREFIX}${encodePathPart(role)}/` : MANIFEST_PREFIX;
    const keys: string[] = [];
    for await (const entry of this.blobStore.listPrefix(prefix)) {
      keys.push(entry.key);
    }
    return keys.sort();
  }
}

function blobBodySize(body: BlobBody): number {
  return typeof body === 'string' ? new TextEncoder().encode(body).byteLength : body.byteLength;
}
