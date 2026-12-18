import type { ToolCallConversation, ToolCallTranscriptEntry } from '@provon/guardrails/types';

/**
 * Incremental evaluation state.
 *
 * The trace log is the single durable conversation store (OTLP ingestion is the
 * only write path). An eval request carries only the entries produced after the
 * client's last cursor; the server merges them on top of the persisted window
 * for the synchronous decision. The merge is request-local: eval never writes
 * conversation content, so an isolate being recycled cannot lose state.
 */

export const MAX_MERGED_TRANSCRIPT_ENTRIES = 32;
export const MAX_MERGED_TRANSCRIPT_CHARS = 12_000;

/**
 * A transcript entry carrying the client-stable event id used for retry-safe
 * de-duplication. The id is transport-only and never reaches the guard kernel.
 */
export type IncrementalTranscriptEntry = ToolCallTranscriptEntry & {
  id?: string;
};

export interface GuardCursorState {
  v: 1;
  conversationId: string;
  /** Persisted trace watermark (epoch ms) the client has already observed. */
  watermark?: number;
}

export function encodeGuardCursor(state: GuardCursorState): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(state)));
}

export function decodeGuardCursor(cursor: unknown): GuardCursorState | null {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 1024) return null;
  try {
    const bytes = fromBase64Url(cursor);
    const json = new TextDecoder().decode(bytes);
    const value = JSON.parse(json) as Partial<GuardCursorState>;
    if (value.v !== 1 || typeof value.conversationId !== 'string' || !value.conversationId) {
      return null;
    }
    const watermark =
      typeof value.watermark === 'number' && Number.isFinite(value.watermark)
        ? value.watermark
        : undefined;
    return { v: 1, conversationId: value.conversationId, ...(watermark ? { watermark } : {}) };
  } catch {
    return null;
  }
}

/**
 * Merge the persisted conversation window with the request's new delta.
 *
 * De-duplication is identity based: a retried delivery replays the same stable
 * entry/call id. Text-only user/assistant repeats are never folded, because a
 * legitimate repeated instruction must survive (content hashing would merge
 * distinct turns).
 */
export function mergeIncrementalConversation(input: {
  stored: ToolCallConversation | null;
  delta: readonly IncrementalTranscriptEntry[];
  retainedUserInstructions?: readonly string[];
  isCompacted?: boolean;
}): ToolCallConversation {
  const storedEntries = (input.stored?.transcript ?? []) as readonly IncrementalTranscriptEntry[];
  const merged = dedupeByIdentity([...storedEntries, ...input.delta]);
  const bounded = boundWindow(merged);
  const retained = input.retainedUserInstructions
    ? [...input.retainedUserInstructions]
    : [...(input.stored?.retainedUserInstructions ?? [])];
  const truncated =
    bounded.dropped || input.stored?.transcriptTruncated === true || hasWindowOverflow(merged);
  return {
    transcript: bounded.entries.map(stripTransportId),
    retainedUserInstructions: retained,
    isCompacted: input.isCompacted === true || input.stored?.isCompacted === true,
    transcriptTruncated: truncated,
  };
}

function dedupeByIdentity(
  entries: readonly IncrementalTranscriptEntry[],
): IncrementalTranscriptEntry[] {
  const seen = new Set<string>();
  const result: IncrementalTranscriptEntry[] = [];
  for (const entry of entries) {
    const keys = identityKeys(entry);
    // An entry carrying both a transport id and a call id must fold against a
    // trace-derived entry that only knows the call id: register every alias.
    if (keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    result.push(entry);
  }
  return result;
}

function identityKeys(entry: IncrementalTranscriptEntry): string[] {
  const keys: string[] = [];
  if (entry.id) keys.push(`id:${entry.id}`);
  if (entry.kind === 'tool_call' && entry.callId) keys.push(`call:${entry.callId}`);
  if (entry.kind === 'tool_output' && entry.callId) keys.push(`out:${entry.callId}`);
  // User/assistant entries without a stable id cannot be safely de-duplicated.
  return keys;
}

function stripTransportId(entry: IncrementalTranscriptEntry): ToolCallTranscriptEntry {
  if (entry.id === undefined) return entry;
  const { id: _id, ...rest } = entry;
  return rest;
}

function hasWindowOverflow(entries: readonly IncrementalTranscriptEntry[]): boolean {
  return entries.length > MAX_MERGED_TRANSCRIPT_ENTRIES;
}

/** Drops the oldest entries until the bounded window fits, keeping newest. */
function boundWindow(entries: readonly IncrementalTranscriptEntry[]): {
  entries: IncrementalTranscriptEntry[];
  dropped: boolean;
} {
  const kept: IncrementalTranscriptEntry[] = [];
  let total = 0;
  let dropped = false;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    const size = entryTextLength(entry);
    if (
      kept.length >= MAX_MERGED_TRANSCRIPT_ENTRIES ||
      total + size > MAX_MERGED_TRANSCRIPT_CHARS
    ) {
      dropped = true;
      continue;
    }
    total += size;
    kept.unshift(entry);
  }
  return { entries: kept, dropped };
}

function entryTextLength(entry: ToolCallTranscriptEntry): number {
  if (entry.kind === 'user' || entry.kind === 'assistant') return entry.text.length;
  if (entry.kind === 'tool_output') return entry.text.length;
  try {
    return JSON.stringify(entry.arguments ?? null).length;
  } catch {
    return 0;
  }
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
