import type { MemoryKind } from './memory-kinds.js';

/**
 * Pure file ↔ database reconciliation planner with identity-aware anchors.
 *
 * Both sides share the deterministic `(kind, content)` fingerprint, but a
 * `provon:<id>` source anchor lets the planner tell whether a divergent file
 * block was edited by the user or is a stale copy of a server-side edit:
 *
 * - A file block whose fingerprint differs from the fingerprint recorded in its
 *   anchor was edited in the file → the file wins and is pushed as an update by
 *   the anchored memory id.
 * - A block that still matches its anchor but whose server row differs was edited
 *   in Workbench/extraction → the server wins and the block is replaced on pull.
 * - Blocks without an anchor are new authoring and are pushed as new statements.
 *
 * The planner never touches disk or HTTP; the dsh/CLI composition root applies
 * the plan and persists sync state.
 */

export interface SyncableFileEntry {
  fingerprint: string;
  kind: MemoryKind;
  content: string;
  /** `provon:<memoryId>` provenance anchor when the block was written by Provon. */
  source?: string | null;
  /** Fingerprint stored in the anchor at the last Provon write. */
  anchorFingerprint?: string | null;
}

export interface SyncableRemoteMemory {
  id: string;
  fingerprint: string;
  kind: MemoryKind;
  content: string;
  topics?: string[];
  confidence?: number;
}

export interface MemorySyncPushUpdate {
  memoryId: string;
  entry: SyncableFileEntry;
}

export interface MemorySyncPlan {
  /** New file-only statements to insert (no anchored server row). */
  pushNew: SyncableFileEntry[];
  /** Anchored file blocks the user edited; update the row by id. */
  pushUpdates: MemorySyncPushUpdate[];
  /** Active database statements missing from the file; append or replace by source. */
  pull: SyncableRemoteMemory[];
  /** Fingerprints present on both sides with identical content. */
  matched: string[];
  /** Fingerprints removed from the file since the previous sync. */
  deletions: string[];
  /** Tombstone set after merging newly detected deletions. */
  tombstones: string[];
  /** Source ids/fingerprints where both sides diverged from the anchor. */
  conflicts: string[];
}

export const MEMORY_TOMBSTONE_MAX = 1_000;

const PROVON_SOURCE_PREFIX = 'provon:';

export function provonMemoryIdFromSource(source: string | null | undefined): string | null {
  if (!source || !source.startsWith(PROVON_SOURCE_PREFIX)) return null;
  const id = source.slice(PROVON_SOURCE_PREFIX.length).trim();
  return id ? id : null;
}

export function planMemorySync(input: {
  fileEntries: readonly SyncableFileEntry[];
  remoteEntries: readonly SyncableRemoteMemory[];
  previousFileFingerprints?: readonly string[];
  tombstones?: readonly string[];
}): MemorySyncPlan {
  const fileByFp = uniqueByFingerprint(input.fileEntries);
  const remoteByFp = uniqueRemoteByFingerprint(input.remoteEntries);
  const remoteById = new Map<string, SyncableRemoteMemory>();
  for (const remote of remoteByFp.values()) remoteById.set(remote.id, remote);

  const fileFps = new Set(fileByFp.keys());
  const remoteFps = new Set(remoteByFp.keys());

  const previous = input.previousFileFingerprints ?? [];
  const deletions = previous.filter((fp) => !fileFps.has(fp));

  const tombstoneSet = new Set(input.tombstones ?? []);
  for (const fp of deletions) tombstoneSet.add(fp);
  const tombstones = [...tombstoneSet].slice(-MEMORY_TOMBSTONE_MAX);
  const tombstoned = new Set(tombstones);

  const pushNew: SyncableFileEntry[] = [];
  const pushUpdates: MemorySyncPushUpdate[] = [];
  const conflicts: string[] = [];
  const matched: string[] = [];

  for (const entry of fileByFp.values()) {
    if (remoteFps.has(entry.fingerprint)) {
      matched.push(entry.fingerprint);
      continue;
    }

    // A deletion tombstone forbids revival. The local bullet is retained (the
    // user's workspace copy) but it must not be pushed again: the server
    // rejects the fingerprint deterministically. A reworded statement gets a
    // new fingerprint and is therefore not skipped.
    if (tombstoned.has(entry.fingerprint)) continue;

    const memoryId = provonMemoryIdFromSource(entry.source);
    const row = memoryId ? remoteById.get(memoryId) : undefined;

    if (row && memoryId) {
      const anchorFp = entry.anchorFingerprint ?? null;
      // A current Provon anchor records the fingerprint at last write. A
      // diverging fingerprint means the user edited the file → file wins and is
      // pushed as an update by id. Otherwise the server row moved (Workbench /
      // extraction) → server wins; the generic pull replaces the block by source.
      const fileEdited = anchorFp !== null && entry.fingerprint !== anchorFp;
      if (fileEdited) {
        pushUpdates.push({ memoryId, entry });
        if (row.fingerprint !== anchorFp) conflicts.push(memoryId);
      }
      continue;
    }

    // No live anchored row: a brand-new statement (or a row that is expired /
    // globally deleted). Push as new; the server tombstone rejects revival.
    pushNew.push(entry);
  }

  const pull = [...remoteByFp.values()].filter(
    (entry) =>
      !fileFps.has(entry.fingerprint) &&
      !tombstoned.has(entry.fingerprint) &&
      !pushUpdates.some((update) => update.memoryId === entry.id),
  );

  return { pushNew, pushUpdates, pull, matched, deletions, tombstones, conflicts };
}

function uniqueByFingerprint(
  entries: readonly SyncableFileEntry[],
): Map<string, SyncableFileEntry> {
  const map = new Map<string, SyncableFileEntry>();
  for (const entry of entries) {
    if (!entry.fingerprint || map.has(entry.fingerprint)) continue;
    map.set(entry.fingerprint, entry);
  }
  return map;
}

function uniqueRemoteByFingerprint(
  entries: readonly SyncableRemoteMemory[],
): Map<string, SyncableRemoteMemory> {
  const map = new Map<string, SyncableRemoteMemory>();
  for (const entry of entries) {
    if (!entry.fingerprint || map.has(entry.fingerprint)) continue;
    map.set(entry.fingerprint, entry);
  }
  return map;
}
