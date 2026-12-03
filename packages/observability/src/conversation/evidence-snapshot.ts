import { fnv1a64BigInt } from 'fnv1a-64';
import type { ConversationActivity } from './evidence-query-service.js';
import { blobProjectObjectDatePrefix, parseBlobDateKey } from '@provon/observability/blob-keys';
import type { BlobBody, BlobStore } from '@provon/observability/blob-store';
import { utf8ByteLength } from '@provon/telemetry-schema';
import {
  conversationTrajectoryEvidenceForActivity,
  type ConversationEvidenceQueryService,
} from './evidence-query-service.js';
import type { ConversationTrajectoryEvidence } from './trajectory.js';

export const CONVERSATION_EVIDENCE_SNAPSHOT_VERSION = 'conversation-evidence-snapshot-v1';
export const DEFAULT_CONVERSATION_EVIDENCE_SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024;

const SNAPSHOT_OBJECT_KIND = 'conversation-evidence-snapshots';

export interface ConversationEvidenceSnapshot {
  version: typeof CONVERSATION_EVIDENCE_SNAPSHOT_VERSION;
  ref: string;
  revision: string;
  project: string;
  activity: ConversationActivity;
  trajectory: ConversationTrajectoryEvidence;
  createdAt: number;
}

export interface ConversationEvidenceSnapshotRepository {
  find(projectId: string, ref: string): Promise<ConversationEvidenceSnapshot | null>;
  save(projectId: string, snapshot: ConversationEvidenceSnapshot): Promise<boolean>;
}

export interface ConversationEvidenceSnapshotMaterializerOptions {
  queryService: ConversationEvidenceQueryService;
  repository: ConversationEvidenceSnapshotRepository;
  clock?: () => number;
}

export class ConversationEvidenceSnapshotMaterializer {
  private readonly clock: () => number;

  constructor(private readonly opts: ConversationEvidenceSnapshotMaterializerOptions) {
    this.clock = opts.clock ?? Date.now;
  }

  async loadOrMaterialize(
    projectId: string,
    activity: ConversationActivity,
    input: { ref: string; revision: string },
  ): Promise<ConversationTrajectoryEvidence | null> {
    const existing = await this.opts.repository.find(projectId, input.ref);
    if (existing) {
      assertSnapshotIdentity(existing, projectId, activity, input);
      return existing.trajectory;
    }

    const trajectory = await conversationTrajectoryEvidenceForActivity(
      this.opts.queryService,
      projectId,
      activity,
    );
    if (!trajectory) return null;
    const snapshot: ConversationEvidenceSnapshot = {
      version: CONVERSATION_EVIDENCE_SNAPSHOT_VERSION,
      ref: input.ref,
      revision: input.revision,
      project: projectId,
      activity,
      trajectory,
      createdAt: this.clock(),
    };
    await this.opts.repository.save(projectId, snapshot);
    return trajectory;
  }
}

export class BlobConversationEvidenceSnapshotRepository implements ConversationEvidenceSnapshotRepository {
  private readonly maxBytes: number;

  constructor(
    private readonly blobStore: BlobStore,
    options: { maxBytes?: number } = {},
  ) {
    this.maxBytes = normalizeMaxBytes(options.maxBytes);
  }

  async find(projectId: string, ref: string): Promise<ConversationEvidenceSnapshot | null> {
    assertSnapshotRefScope(projectId, ref);
    const body = await this.blobStore.get(ref);
    if (body === null) return null;
    const text = boundedSnapshotText(body, this.maxBytes);
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch (error) {
      throw new Error(`Conversation evidence snapshot is invalid JSON: ${errorMessage(error)}`);
    }
    if (!isConversationEvidenceSnapshot(value)) {
      throw new Error('Conversation evidence snapshot has an invalid shape');
    }
    assertSnapshotRefScope(projectId, value.ref);
    assertSnapshotProject(value, projectId);
    return value;
  }

  async save(projectId: string, snapshot: ConversationEvidenceSnapshot): Promise<boolean> {
    assertSnapshotRefScope(projectId, snapshot.ref);
    assertSnapshotProject(snapshot, projectId);
    const body = JSON.stringify(snapshot);
    const sizeBytes = utf8ByteLength(body);
    if (sizeBytes > this.maxBytes) return false;
    await this.blobStore.put({ key: snapshot.ref, body });
    return true;
  }
}

export class ConversationEvidenceSnapshotSizeLimitError extends Error {
  constructor(
    readonly sizeBytes: number,
    readonly maxBytes: number,
  ) {
    super(`Conversation evidence snapshot exceeds maximum size (${sizeBytes} > ${maxBytes} bytes)`);
    this.name = 'ConversationEvidenceSnapshotSizeLimitError';
  }
}

export function conversationEvidenceSnapshotRef(input: {
  projectId: string;
  conversationId: string;
  revision: string;
  timeMs: number;
}): string {
  const conversationId = input.conversationId.trim();
  const revision = input.revision.trim();
  if (!conversationId)
    throw new Error('Conversation evidence snapshot conversation id is required');
  if (!revision) throw new Error('Conversation evidence snapshot revision is required');
  if (!Number.isFinite(input.timeMs)) {
    throw new Error('Conversation evidence snapshot time must be finite');
  }
  const objectId = hashConversationEvidenceSnapshotId(input.projectId, conversationId, revision);
  return `${blobProjectObjectDatePrefix({
    projectId: input.projectId,
    timeMs: input.timeMs,
    objectKind: SNAPSHOT_OBJECT_KIND,
  })}${objectId}.json`;
}

export function conversationEvidenceSnapshotRevision(input: {
  conversationId: string;
  activityWatermark: number;
}): string {
  const conversationId = input.conversationId.trim();
  if (!conversationId)
    throw new Error('Conversation evidence snapshot conversation id is required');
  if (!Number.isFinite(input.activityWatermark)) {
    throw new Error('Conversation evidence snapshot activity watermark must be finite');
  }
  return hashConversationEvidenceRevisionId(conversationId, input.activityWatermark);
}

/** Snapshot object id (blob key object segment): deterministic digest of project + conversation + revision. */
export function hashConversationEvidenceSnapshotId(
  projectId: string,
  conversationId: string,
  revision: string,
): string {
  return snapshotDerivedId('obes', [projectId, conversationId, revision]);
}

/** Snapshot revision number: deterministic digest of conversation + watermark. */
export function hashConversationEvidenceRevisionId(
  conversationId: string,
  activityWatermark: number,
): string {
  return snapshotDerivedId('ober', [conversationId, String(activityWatermark)]);
}

/**
 * Snapshot deterministic identity digest: the supplied fixed four-letter
 * prefix plus a fixed-width 13-character base36 FNV-1a 64 digest from
 * `fnv1a-64`. The part list is JSON-encoded before hashing so part boundaries
 * stay unforgeable and the same input always reproduces the id.
 */
function snapshotDerivedId(prefix: string, parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${prefix}${digest}`;
}

function assertSnapshotIdentity(
  snapshot: ConversationEvidenceSnapshot,
  projectId: string,
  activity: ConversationActivity,
  input: { ref: string; revision: string },
): void {
  if (
    snapshot.ref !== input.ref ||
    snapshot.revision !== input.revision ||
    snapshot.project !== projectId ||
    snapshot.activity.conversationId !== activity.conversationId ||
    snapshot.activity.lastActivityAt !== activity.lastActivityAt ||
    snapshot.trajectory.conversationId !== activity.conversationId
  ) {
    throw new Error('Conversation evidence snapshot identity does not match the analysis job');
  }
}

function assertSnapshotProject(snapshot: ConversationEvidenceSnapshot, projectId: string): void {
  if (snapshot.project !== projectId) {
    throw new Error('Conversation evidence snapshot project does not match the repository scope');
  }
}

function assertSnapshotRefScope(projectId: string, ref: string): void {
  const parsed = parseBlobDateKey(ref);
  if (!parsed || parsed.projectId !== projectId || parsed.objectKind !== SNAPSHOT_OBJECT_KIND) {
    throw new Error('Conversation evidence snapshot ref is outside the project scope');
  }
}

function boundedSnapshotText(body: BlobBody, maxBytes: number): string {
  const sizeBytes = typeof body === 'string' ? utf8ByteLength(body) : body.byteLength;
  if (sizeBytes > maxBytes) {
    throw new ConversationEvidenceSnapshotSizeLimitError(sizeBytes, maxBytes);
  }
  return typeof body === 'string' ? body : new TextDecoder().decode(body);
}

function normalizeMaxBytes(value: number | undefined): number {
  return Number.isFinite(value)
    ? Math.max(1, Math.floor(value!))
    : DEFAULT_CONVERSATION_EVIDENCE_SNAPSHOT_MAX_BYTES;
}

function isConversationEvidenceSnapshot(value: unknown): value is ConversationEvidenceSnapshot {
  if (!isRecord(value)) return false;
  const project = value['project'];
  const activity = value['activity'];
  const trajectory = value['trajectory'];
  return (
    value['version'] === CONVERSATION_EVIDENCE_SNAPSHOT_VERSION &&
    typeof value['ref'] === 'string' &&
    typeof value['revision'] === 'string' &&
    typeof value['createdAt'] === 'number' &&
    typeof project === 'string' &&
    isRecord(activity) &&
    typeof activity['conversationId'] === 'string' &&
    typeof activity['firstActivityAt'] === 'number' &&
    typeof activity['lastActivityAt'] === 'number' &&
    Array.isArray(activity['sampleTraceIds']) &&
    isRecord(trajectory) &&
    trajectory['version'] === 'conversation-trajectory-v2' &&
    typeof trajectory['conversationId'] === 'string' &&
    Array.isArray(trajectory['traceIds']) &&
    Array.isArray(trajectory['events'])
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
