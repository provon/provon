// Durable per-session watermarks shared by the two consumers of one transcript
// record stream:
//
//   - guard: the opaque guard cursor + stable entry ids already delivered to
//     POST /v1/guard (the server merges the delta into its conversation window);
//   - trace: stable OTel span ids whose batches the OTLP intake accepted.
//
// Guard and trace run in separate short-lived hook processes, so the
// watermarks must survive on disk. Each consumer advances its OWN position
// only after the server accepted the batch: the eval response carries the new
// cursor; OTLP 2xx is the trace acknowledgement. A failed batch leaves the
// position untouched and the next hook replays the same stable ids, which the
// server de-duplicates.
//
// The file is runtime watermark data, not credentials. Every failure here is
// degradable: a missing/corrupt/readonly file yields empty positions and only
// costs a bounded redundant replay.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { acquireDirectoryLockBlocking } from './directory-lock.js';

export const SESSION_CHECKPOINT_STATE_VERSION = 3;

/** Guard deltas use a bounded recent window. */
const MAX_GUARD_IDS = 1_000;
/** Trace can project the whole session, so retain enough ACK IDs to avoid replay. */
const MAX_TRACE_IDS = 20_000;
/** Bound the file when many conversations accumulate over time. */
const MAX_CONVERSATIONS = 200;

export interface GuardCheckpoint {
  /** Opaque server cursor to echo on the next delta request. */
  cursor?: string;
  /** Stable delta entry ids already delivered. */
  sentIds: string[];
  updatedAtMs: number;
}

export interface TraceCheckpoint {
  /** Stable child span ids acknowledged by OTLP intake. */
  ackedSpanIds: string[];
  /** Hash of the last root span accepted by OTLP intake. */
  rootHash?: string;
  updatedAtMs: number;
}

export interface SessionCheckpointEntry {
  guard?: GuardCheckpoint;
  trace?: TraceCheckpoint;
  updatedAtMs: number;
}

interface SessionCheckpointStateFile {
  version: typeof SESSION_CHECKPOINT_STATE_VERSION;
  conversations: Record<string, SessionCheckpointEntry>;
}

export interface SessionCheckpointStore {
  readonly filePath: string;
  loadGuard(conversationId: string, targetKey?: string): GuardCheckpoint | null;
  recordGuardDelivered(
    conversationId: string,
    update: { cursor?: string | null; ids: readonly string[] },
    targetKey?: string,
  ): GuardCheckpoint;
  /**
   * Drop a server-rejected opaque cursor while retaining the delivered ids, so
   * the next request re-baselines without a cursor instead of replaying the
   * same invalid token. No-op when there is no guard position.
   */
  clearGuardCursor(conversationId: string, targetKey?: string): void;
  loadTrace(conversationId: string, targetKey?: string): TraceCheckpoint | null;
  recordTraceAcked(
    conversationId: string,
    update: { spanIds: readonly string[]; rootHash?: string },
    targetKey?: string,
  ): TraceCheckpoint;
}

export function defaultSessionCheckpointPath(
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = env['PROVON_SESSION_STATE_FILE']?.trim();
  if (explicit) return explicit;
  const xdgState = env['XDG_STATE_HOME']?.trim();
  if (xdgState) return join(xdgState, 'provon', 'session-checkpoints.json');
  const home = env['HOME']?.trim() || homedir();
  return join(home, '.local', 'state', 'provon', 'session-checkpoints.json');
}

/**
 * Namespace watermarks per reporting target so multiple projects/endpoints do
 * not share one position. A single-target install uses an undefined key and
 * the plain conversation id.
 */
export function targetCheckpointKey(target: {
  apiUrl: string;
  projectId: string;
  apiKey?: string;
}): string {
  return createHash('sha256')
    .update([target.apiUrl, target.projectId, target.apiKey ?? ''].join('\n'))
    .digest('hex')
    .slice(0, 16);
}

export function createSessionCheckpointStore(
  options: { filePath?: string; now?: () => number } = {},
): SessionCheckpointStore {
  const filePath = options.filePath ?? defaultSessionCheckpointPath();
  const now = options.now ?? (() => Date.now());

  return {
    filePath,

    loadGuard(conversationId, targetKey) {
      const entry = readStateFile(filePath).conversations[checkpointKey(conversationId, targetKey)];
      return entry?.guard ? { ...entry.guard, sentIds: [...entry.guard.sentIds] } : null;
    },

    recordGuardDelivered(conversationId, update, targetKey) {
      return withStateWriteLock(filePath, () => {
        const file = readStateFile(filePath);
        const key = checkpointKey(conversationId, targetKey);
        const previous = file.conversations[key];
        const guard: GuardCheckpoint = {
          sentIds: mergeIds(previous?.guard?.sentIds ?? [], update.ids, MAX_GUARD_IDS),
          updatedAtMs: now(),
          ...(typeof update.cursor === 'string' && update.cursor
            ? { cursor: update.cursor }
            : previous?.guard?.cursor
              ? { cursor: previous.guard.cursor }
              : {}),
        };
        commit(file, key, { ...previous, guard, updatedAtMs: now() }, filePath);
        return guard;
      });
    },

    clearGuardCursor(conversationId, targetKey) {
      withStateWriteLock(filePath, () => {
        const file = readStateFile(filePath);
        const key = checkpointKey(conversationId, targetKey);
        const previous = file.conversations[key];
        if (!previous?.guard?.cursor) return;
        const guard: GuardCheckpoint = { ...previous.guard };
        delete guard.cursor;
        commit(file, key, { ...previous, guard, updatedAtMs: now() }, filePath);
      });
    },

    loadTrace(conversationId, targetKey) {
      const entry = readStateFile(filePath).conversations[checkpointKey(conversationId, targetKey)];
      return entry?.trace
        ? {
            ...entry.trace,
            ackedSpanIds: [...entry.trace.ackedSpanIds],
            ...(entry.trace.rootHash ? { rootHash: entry.trace.rootHash } : {}),
          }
        : null;
    },

    recordTraceAcked(conversationId, update, targetKey) {
      return withStateWriteLock(filePath, () => {
        const file = readStateFile(filePath);
        const key = checkpointKey(conversationId, targetKey);
        const previous = file.conversations[key];
        const trace: TraceCheckpoint = {
          ackedSpanIds: mergeIds(
            previous?.trace?.ackedSpanIds ?? [],
            update.spanIds,
            MAX_TRACE_IDS,
          ),
          ...(typeof update.rootHash === 'string' && update.rootHash
            ? { rootHash: update.rootHash }
            : previous?.trace?.rootHash
              ? { rootHash: previous.trace.rootHash }
              : {}),
          updatedAtMs: now(),
        };
        commit(file, key, { ...previous, trace, updatedAtMs: now() }, filePath);
        return trace;
      });
    },
  };
}

function withStateWriteLock<T>(filePath: string, operation: () => T): T {
  mkdirSync(dirname(filePath), { recursive: true });
  const lock = acquireDirectoryLockBlocking(`${filePath}.write-lock`, {
    staleMs: 5_000,
    timeoutMs: 15_000,
    retryMs: 20,
  });
  try {
    return operation();
  } finally {
    lock.release();
  }
}

function commit(
  file: SessionCheckpointStateFile,
  key: string,
  entry: SessionCheckpointEntry,
  filePath: string,
): void {
  file.conversations[key] = entry;
  pruneConversations(file.conversations);
  writeStateFile(filePath, file);
}

function checkpointKey(conversationId: string, targetKey?: string): string {
  return targetKey ? `${conversationId}#${targetKey}` : conversationId;
}

function mergeIds(previous: readonly string[], added: readonly string[], limit: number): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const id of [...previous, ...added]) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    merged.push(id);
  }
  return merged.slice(-limit);
}

/** Drop least-recently-updated conversations when the file grows past the cap. */
function pruneConversations(conversations: Record<string, SessionCheckpointEntry>): void {
  const ids = Object.keys(conversations);
  if (ids.length <= MAX_CONVERSATIONS) return;
  ids
    .sort(
      (left, right) =>
        (conversations[left]?.updatedAtMs ?? 0) - (conversations[right]?.updatedAtMs ?? 0),
    )
    .slice(0, ids.length - MAX_CONVERSATIONS)
    .forEach((id) => delete conversations[id]);
}

function readStateFile(filePath: string): SessionCheckpointStateFile {
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return emptyStateFile();
    const record = parsed as Partial<SessionCheckpointStateFile>;
    if (record.version !== SESSION_CHECKPOINT_STATE_VERSION || !record.conversations) {
      return emptyStateFile();
    }
    const conversations: Record<string, SessionCheckpointEntry> = {};
    for (const [id, value] of Object.entries(record.conversations)) {
      if (!value || typeof value !== 'object') continue;
      const entry = value as Partial<SessionCheckpointEntry>;
      const normalized: SessionCheckpointEntry = {
        updatedAtMs: typeof entry.updatedAtMs === 'number' ? entry.updatedAtMs : 0,
      };
      if (entry.guard && Array.isArray(entry.guard.sentIds)) {
        normalized.guard = {
          sentIds: entry.guard.sentIds.filter((item): item is string => typeof item === 'string'),
          updatedAtMs: typeof entry.guard.updatedAtMs === 'number' ? entry.guard.updatedAtMs : 0,
          ...(typeof entry.guard.cursor === 'string' && entry.guard.cursor
            ? { cursor: entry.guard.cursor }
            : {}),
        };
      }
      if (entry.trace && Array.isArray(entry.trace.ackedSpanIds)) {
        normalized.trace = {
          ackedSpanIds: entry.trace.ackedSpanIds.filter(
            (item): item is string => typeof item === 'string',
          ),
          ...(typeof entry.trace.rootHash === 'string' && entry.trace.rootHash
            ? { rootHash: entry.trace.rootHash }
            : {}),
          updatedAtMs: typeof entry.trace.updatedAtMs === 'number' ? entry.trace.updatedAtMs : 0,
        };
      }
      conversations[id] = normalized;
    }
    return { version: SESSION_CHECKPOINT_STATE_VERSION, conversations };
  } catch {
    return emptyStateFile();
  }
}

function emptyStateFile(): SessionCheckpointStateFile {
  return { version: SESSION_CHECKPOINT_STATE_VERSION, conversations: {} };
}

function writeStateFile(filePath: string, file: SessionCheckpointStateFile): void {
  mkdirSync(dirname(filePath), { recursive: true });
  // Write a unique sibling then atomically rename so a concurrent hook never
  // observes a half-written JSON document.
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporaryPath, filePath);
}
