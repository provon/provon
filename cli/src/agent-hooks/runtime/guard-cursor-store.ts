// Durable incremental state for the guard eval delta.
//
// Guard hooks run in a fresh short-lived process per tool call, so an in-memory
// Map would forget the watermark between invocations. The store keeps, per
// conversationId, the opaque server cursor and the stable ids of every delta
// entry already delivered. The file lives in the same XDG state area as the
// sync state store (`~/.local/state/provon`); it is runtime watermark data, not
// credential config.
//
// The guard path treats every failure here as degradable: a missing or
// unreadable file yields no known ids, so the caller re-sends a bounded recent
// window. Entry ids are deterministic and the server de-duplicates by id, so a
// re-send after a lost/readonly state file cannot duplicate conversation
// content. Write failures are likewise swallowed by the caller; the decision
// must never be blocked by cursor bookkeeping.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const GUARD_CURSOR_STATE_VERSION = 1;

/** Keep enough ids to cover every entry the tail window can re-project. */
const MAX_SENT_IDS_PER_CONVERSATION = 1_000;

/** Bound the file when many conversations accumulate over time. */
const MAX_CONVERSATIONS = 200;

export interface GuardConversationCursorState {
  /** Opaque cursor returned by the last accepted eval response. */
  cursor?: string;
  /** Stable delta entry ids already delivered, oldest first. */
  sentIds: string[];
  updatedAtMs: number;
}

interface GuardCursorStateFile {
  version: typeof GUARD_CURSOR_STATE_VERSION;
  conversations: Record<string, GuardConversationCursorState>;
}

export interface GuardCursorStore {
  readonly filePath: string;
  /** Returns null when there is no usable state (absent, corrupt, unreadable). */
  load(conversationId: string, targetKey?: string): GuardConversationCursorState | null;
  /**
   * Merge newly delivered ids and the newest server cursor into the durable
   * record. Reads the latest file first so sequential and in-process calls
   * merge instead of overwriting. Separate hook processes are not locked: a
   * true read-modify-write race can still lose one batch's ids. That is safe by
   * contract — the next hook re-sends the bounded window and the server folds
   * overlapping entries by stable id/call id, so a lost update only costs a
   * redundant request.
   */
  recordDelivered(
    conversationId: string,
    update: { cursor?: string | null; ids: readonly string[] },
    targetKey?: string,
  ): GuardConversationCursorState;
}

export function defaultGuardCursorStatePath(
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = env['PROVON_GUARD_STATE_FILE']?.trim();
  if (explicit) return explicit;
  const xdgState = env['XDG_STATE_HOME']?.trim();
  if (xdgState) return join(xdgState, 'provon', 'guard-eval-cursors.json');
  const home = env['HOME']?.trim() || homedir();
  return join(home, '.local', 'state', 'provon', 'guard-eval-cursors.json');
}

export function createGuardCursorStore(
  options: { filePath?: string; now?: () => number } = {},
): GuardCursorStore {
  const filePath = options.filePath ?? defaultGuardCursorStatePath();
  const now = options.now ?? (() => Date.now());

  return {
    filePath,

    load(conversationId, targetKey) {
      const file = readStateFile(filePath);
      const state = file.conversations[cursorStateKey(conversationId, targetKey)];
      if (!state || !Array.isArray(state.sentIds)) return null;
      return {
        sentIds: state.sentIds.filter((id): id is string => typeof id === 'string'),
        updatedAtMs: typeof state.updatedAtMs === 'number' ? state.updatedAtMs : 0,
        ...(typeof state.cursor === 'string' && state.cursor ? { cursor: state.cursor } : {}),
      };
    },

    recordDelivered(conversationId, update, targetKey) {
      const file = readStateFile(filePath);
      const stateKey = cursorStateKey(conversationId, targetKey);
      const previous = file.conversations[stateKey];
      const sentIds = mergeSentIds(previous?.sentIds ?? [], update.ids);
      const cursor =
        typeof update.cursor === 'string' && update.cursor ? update.cursor : previous?.cursor;
      const next: GuardConversationCursorState = {
        sentIds,
        updatedAtMs: now(),
        ...(cursor ? { cursor } : {}),
      };
      file.conversations[stateKey] = next;
      pruneConversations(file.conversations);
      writeStateFile(filePath, file);
      return next;
    },
  };
}

function readStateFile(filePath: string): GuardCursorStateFile {
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return emptyStateFile();
    const record = parsed as Partial<GuardCursorStateFile>;
    if (record.version !== GUARD_CURSOR_STATE_VERSION || !record.conversations) {
      return emptyStateFile();
    }
    const conversations: Record<string, GuardConversationCursorState> = {};
    for (const [id, value] of Object.entries(record.conversations)) {
      if (!value || typeof value !== 'object' || !Array.isArray(value.sentIds)) continue;
      conversations[id] = {
        sentIds: value.sentIds.filter((entry): entry is string => typeof entry === 'string'),
        updatedAtMs: typeof value.updatedAtMs === 'number' ? value.updatedAtMs : 0,
        ...(typeof value.cursor === 'string' && value.cursor ? { cursor: value.cursor } : {}),
      };
    }
    return { version: GUARD_CURSOR_STATE_VERSION, conversations };
  } catch {
    return emptyStateFile();
  }
}

function emptyStateFile(): GuardCursorStateFile {
  return { version: GUARD_CURSOR_STATE_VERSION, conversations: {} };
}

function cursorStateKey(conversationId: string, targetKey?: string): string {
  return targetKey ? `${conversationId}#${targetKey}` : conversationId;
}

function mergeSentIds(previous: readonly string[], added: readonly string[]): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const id of [...previous, ...added]) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    merged.push(id);
  }
  return merged.slice(-MAX_SENT_IDS_PER_CONVERSATION);
}

/** Drop least-recently-updated conversations when the file grows past the cap. */
function pruneConversations(conversations: Record<string, GuardConversationCursorState>): void {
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

function writeStateFile(filePath: string, file: GuardCursorStateFile): void {
  mkdirSync(dirname(filePath), { recursive: true });
  // Write a unique sibling then atomically rename so a concurrent hook never
  // observes a half-written JSON document.
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporaryPath, filePath);
}
