import {
  planMemorySync,
  validateMemoryContent,
  isMemoryKind,
  type MemoryDocumentEntry,
  type MemoryEntryInput,
  type MemoryRecord,
} from '@provon/memory';
import type { FileSyncEntryWire } from './client.js';
import type { Logger } from './dsh-types.js';
import { emptyMemorySyncState, type MemorySyncState } from './memory-sync-state.js';

export interface MemoryRemotePort {
  listMemories(): Promise<MemoryRecord[]>;
  syncMemories(entries: readonly FileSyncEntryWire[]): Promise<{
    upserted: number;
    tombstonedFingerprints?: string[];
    conflictedFingerprints?: string[];
    synced?: Array<{ id: string; fingerprint: string }>;
  }>;
}

export interface MemoryFileSyncPort {
  listEntries(): Promise<MemoryDocumentEntry[]>;
  remember(input: MemoryEntryInput, now?: number): Promise<unknown>;
}

export interface MemorySyncStatePort {
  load(): Promise<MemorySyncState>;
  save(state: MemorySyncState): Promise<void>;
}

export interface MemorySyncOutcome {
  /** True when the reconciliation ran against the remote (pull/push attempted). */
  synced: boolean;
  pulled: number;
  pushed: number;
  /** This run observed HTTP 403 on push: the key lacks memory:write. */
  pushForbidden: boolean;
  /** This run observed HTTP 401 on read or push: the key is invalid/expired. */
  unauthorized: boolean;
  remoteReachable: boolean;
  /** File entries that failed the wire contract and were not pushed. */
  skippedInvalid: number;
  /** Fingerprints known to be globally tombstoned (server rejection or in-process cache). */
  tombstoned: string[];
  /** Anchored entries where both the file and server diverged from the anchor. */
  conflicts: number;
  error?: string;
}

const SKIPPED: MemorySyncOutcome = {
  synced: false,
  pulled: 0,
  pushed: 0,
  pushForbidden: false,
  unauthorized: false,
  remoteReachable: false,
  skippedInvalid: 0,
  tombstoned: [],
  conflicts: 0,
};

/**
 * Orchestrates one file ↔ database reconciliation. All critical sections run
 * through a per-engine chain so a session-start sync and a post-`remember` sync
 * never interleave their read-modify-write cycles. Every remote failure is
 * contained: the local MEMORY.md snapshot remains usable.
 */
export class MemorySyncEngine {
  private chain: Promise<MemorySyncOutcome> = Promise.resolve(SKIPPED);
  /**
   * Fingerprints the server has confirmed as globally deleted this process.
   * This is a short-lived cache of server-owned truth (the server keeps the
   * durable tombstone and rejects revival): it stops the long-lived plugin
   * from re-pushing the same rejected bullet on every session sync. A process
   * restart relearns at most one rejected push; local-removal intent lives in
   * the persisted sync state and is a different concern.
   */
  private readonly globallyTombstoned = new Set<string>();

  constructor(
    private readonly deps: {
      file: MemoryFileSyncPort;
      remote: MemoryRemotePort | null;
      state: MemorySyncStatePort;
      now?: () => number;
      logger?: Pick<Logger, 'warn' | 'debug'>;
      onUnauthorized?: () => void;
    },
  ) {}

  reconcile(): Promise<MemorySyncOutcome> {
    const run = this.chain.then(() => this.runOnce());
    // Keep the chain alive even if a reconciliation rejects; runOnce lets a
    // local read failure propagate so callers never treat an unreadable file as
    // an empty one. This tail only guarantees sequencing.
    this.chain = run.then(
      () => SKIPPED,
      () => SKIPPED,
    );
    return run;
  }

  private async runOnce(): Promise<MemorySyncOutcome> {
    const now = this.deps.now?.() ?? Date.now();
    if (!this.deps.remote) return SKIPPED;

    const state = await this.deps.state.load();
    // A read failure rejects here, before any deletion/tombstone planning: an
    // unreadable document must never look like an empty one.
    const fileEntries = await this.deps.file.listEntries();

    let remote: MemoryRecord[];
    try {
      remote = await this.deps.remote.listMemories();
    } catch (error) {
      const status = errorStatus(error);
      const message = errorMessage(error);
      if (status === 401) this.deps.onUnauthorized?.();
      this.deps.logger?.debug?.(`provon memory sync: remote read failed: ${message}`);
      return {
        ...SKIPPED,
        remoteReachable: false,
        unauthorized: status === 401,
        error: status === 401 ? 'Provon rejected the project API key.' : message,
      };
    }

    const plan = planMemorySync({
      fileEntries,
      remoteEntries: remote,
      previousFileFingerprints: state.lastFileFingerprints,
      tombstones: state.tombstones,
    });

    // Pull database-only / server-edited statements into MEMORY.md. `remember`
    // replaces an existing block in place when the same provon source id is
    // present, so a server edit does not append a duplicate.
    let pulled = 0;
    for (const record of plan.pull) {
      try {
        await this.deps.file.remember({
          kind: record.kind,
          content: record.content,
          topics: record.topics,
          confidence: record.confidence,
          source: `provon:${record.id}`,
        });
        pulled += 1;
      } catch (error) {
        this.deps.logger?.warn?.(
          `provon memory sync: failed to pull ${record.id}: ${errorMessage(error)}`,
        );
      }
    }

    // Build the push set: new statements plus anchored file edits (by id).
    const plannedOperations: Array<{ entry: MemoryDocumentEntry; memoryId?: string }> = [
      ...plan.pushNew.map((entry) => ({ entry: entry as MemoryDocumentEntry })),
      ...plan.pushUpdates.map((update) => ({
        entry: update.entry as MemoryDocumentEntry,
        memoryId: update.memoryId,
      })),
    ];
    // Skip fingerprints already confirmed globally deleted in this process.
    // They stay in the local file but are not re-pushed; report them so an
    // explicit `remember` of the same wording can roll its bullet back.
    const knownSkippedTombstones: string[] = [];
    const pushOperations = plannedOperations.filter((op) => {
      if (!this.globallyTombstoned.has(op.entry.fingerprint)) return true;
      knownSkippedTombstones.push(op.entry.fingerprint);
      return false;
    });

    let pushed = 0;
    let skippedInvalid = 0;
    const tombstoned: string[] = [];
    const conflicted: string[] = [];
    let pushForbidden = false;
    let unauthorized = false;
    let syncError: string | undefined;

    if (pushOperations.length > 0) {
      const wire: FileSyncEntryWire[] = [];
      for (const op of pushOperations) {
        const entry = op.entry;
        if (!isMemoryKind(entry.kind) || validateMemoryContent(entry.content) !== null) {
          skippedInvalid += 1;
          continue;
        }
        wire.push({
          kind: entry.kind,
          content: entry.content,
          ...(entry.topics.length > 0 ? { topics: entry.topics } : {}),
          ...(entry.confidence !== null ? { confidence: entry.confidence } : {}),
          ...(entry.source ? { source: entry.source } : {}),
          ...(op.memoryId ? { id: op.memoryId } : {}),
        });
      }

      const syncedById = new Map<string, { id: string; fingerprint: string }>();
      for (const batch of chunk(wire, SYNC_BATCH_SIZE)) {
        try {
          const result = await this.deps.remote.syncMemories(batch);
          pushed += result.upserted;
          for (const fp of result.tombstonedFingerprints ?? []) {
            if (!tombstoned.includes(fp)) tombstoned.push(fp);
            this.globallyTombstoned.add(fp);
          }
          for (const fp of result.conflictedFingerprints ?? []) {
            if (!conflicted.includes(fp)) conflicted.push(fp);
          }
          for (const item of result.synced ?? []) syncedById.set(item.fingerprint, item);
        } catch (error) {
          const status = errorStatus(error);
          if (status === 403) {
            pushForbidden = true;
            syncError = 'Project key lacks memory:write; file memories stay local.';
          } else if (status === 401) {
            unauthorized = true;
            syncError = 'Provon rejected the project API key; file memories stay local.';
            this.deps.onUnauthorized?.();
          } else {
            syncError = errorMessage(error);
          }
          this.deps.logger?.warn?.(`provon memory sync: push failed: ${syncError}`);
          break;
        }
      }

      // Stamp server ids / refreshed fingerprint anchors onto the blocks we
      // pushed so future edits are identity-aware and converge in place.
      for (const [fingerprint, server] of syncedById) {
        const op = pushOperations.find((candidate) => candidate.entry.fingerprint === fingerprint);
        if (!op) continue;
        try {
          await this.deps.file.remember({
            kind: op.entry.kind,
            content: op.entry.content,
            topics: op.entry.topics,
            confidence: op.entry.confidence,
            source: `provon:${server.id}`,
          });
        } catch (error) {
          this.deps.logger?.debug?.(
            `provon memory sync: anchor stamp failed for ${server.id}: ${errorMessage(error)}`,
          );
        }
      }
    }

    const finalEntries = await this.deps.file.listEntries();
    const pushAttempted = pushOperations.length > 0;
    const nextState: MemorySyncState = {
      ...emptyMemorySyncState(),
      lastFileFingerprints: finalEntries.map((entry) => entry.fingerprint),
      tombstones: plan.tombstones,
      lastSyncAt: now,
      // Keep the last-known grant when this run had nothing to push; a fresh
      // attempt overwrites it (including clearing it on success).
      pushForbidden: pushAttempted ? pushForbidden : state.pushForbidden,
      lastError: syncError ?? null,
    };
    await this.deps.state.save(nextState).catch((error) => {
      this.deps.logger?.warn?.(`provon memory sync: state save failed: ${errorMessage(error)}`);
    });

    // Report both server-rejected fingerprints and ones skipped from the
    // in-process cache so an explicit `remember` of the same wording rolls back.
    const tombstonedOutcome = [...new Set([...tombstoned, ...knownSkippedTombstones])];

    return {
      synced: true,
      pulled,
      pushed,
      pushForbidden,
      unauthorized,
      remoteReachable: true,
      skippedInvalid,
      tombstoned: tombstonedOutcome,
      conflicts: plan.conflicts.length + conflicted.length,
      error: syncError,
    };
  }
}

/**
 * Server `parseSyncEntries` rejects a whole batch above this size. The plugin
 * chunks its push to stay under it instead of failing every entry at once.
 */
const SYNC_BATCH_SIZE = 200;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}

function errorStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
