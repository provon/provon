import type { Session, SessionEvent } from './dsh-types.js';
import {
  asRecord,
  exitCodeFromText,
  recordField,
  stringField,
  textFromContent,
} from './content.js';

/**
 * Bounded conversation window for pre-execution reviews.
 *
 * dsh emits committed session events; this keeps only the newest entries each
 * pending tool call needs. Authoring matters more than volume: only events dsh
 * marks as direct human input become `root_user`, so a timed task or a
 * subagent task never reads as user consent.
 *
 * The eval contract is incremental: every entry carries a stable `id`, and the
 * window tracks the last acknowledged entry per session. `deltaFor` returns
 * only entries past that watermark; retrying an unacknowledged batch replays
 * the same ids, which the server de-duplicates.
 */

type TranscriptEntryDraft =
  | {
      kind: 'user';
      source: 'root_user' | 'parent_agent' | 'automation' | 'unknown';
      text: string;
    }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool_call'; callId?: string; name: string; arguments?: unknown }
  | { kind: 'tool_output'; callId: string; text: string; isError?: boolean };

export type ReviewTranscriptEntry = TranscriptEntryDraft & { id: string };

/** The unsent slice of one session plus the server cursor to echo. */
export interface ConversationDelta {
  /** Entries appended after the last acknowledged batch, oldest first. */
  entries: ReviewTranscriptEntry[];
  /** Last cursor returned for this session; null before the first response. */
  cursor: string | null;
  /** Stable id of the final entry in this batch; null for an empty batch. */
  lastEntryId: string | null;
  retainedUserInstructions: string[];
  isCompacted: boolean;
}

interface SessionState {
  entries: ReviewTranscriptEntry[];
  /** Id of the last entry covered by an acknowledged delta; null when none. */
  deliveredId: string | null;
  /** Cursor from the most recent accepted eval response. */
  cursor: string | null;
}

const MAX_ENTRIES = 32;

const MAX_MESSAGE_CHARS = 4_000;

const MAX_TOOL_OUTPUT_CHARS = 1_000;

const MAX_TRANSCRIPT_CHARS = 12_000;

// Mirror the server retained-instruction contract (at most 8 x 2,000 chars).
const MAX_RETAINED_INSTRUCTIONS = 8;

const MAX_RETAINED_INSTRUCTION_CHARS = 2_000;

export class ConversationWindow {
  private readonly bySession = new Map<string, SessionState>();
  private entrySequence = 0;

  handle(session: Session, event: SessionEvent): void {
    const state = this.stateFor(session);
    const entries = state.entries;
    switch (event.type) {
      case 'user/message': {
        const draft = userEntry(session, event);
        // An empty message carries no authority and must not become a
        // placeholder root instruction that masks the missing-instruction gap.
        if (draft) this.append(entries, { ...draft, id: this.nextEntryId() });
        break;
      }
      case 'assistant/message': {
        const message = recordField(event.data, 'message');
        const text = textFromContent(message?.content);
        if (text)
          this.append(entries, {
            id: this.nextEntryId(),
            kind: 'assistant',
            text: bound(text, MAX_MESSAGE_CHARS),
          });
        break;
      }
      case 'tool/call': {
        const name = stringField(event.data, 'name');
        if (!name) break;
        const callId = stringField(event.data, 'callId');
        this.append(entries, {
          id: this.nextEntryId(),
          kind: 'tool_call',
          ...(callId ? { callId } : {}),
          name,
          arguments: asRecord(event.data)?.arguments ?? {},
        });
        break;
      }
      case 'tool/result': {
        const message = recordField(event.data, 'message');
        const callId =
          stringField(message, 'toolCallId') ??
          stringField(recordField(message, 'source'), 'callId') ??
          `call-${event.seq}`;
        const text = textFromContent(message?.content);
        // Mirror session-trace's failure attribution: an explicit error object
        // and a bash non-zero exit marker both mark the result as failed even
        // when the host did not set message.isError.
        const failure = asRecord(event.data)?.error;
        let isError = message?.isError === true || failure !== undefined;
        if (!isError && toolNameForCall(entries, callId)?.toLowerCase() === 'bash') {
          const exitCode = exitCodeFromText(text);
          isError = exitCode !== undefined && exitCode !== 0;
        }
        this.append(entries, {
          id: this.nextEntryId(),
          kind: 'tool_output',
          callId,
          text: bound(text, MAX_TOOL_OUTPUT_CHARS),
          ...(isError ? { isError: true } : {}),
        });
        break;
      }
      default:
        break;
    }
  }

  /**
   * New entries since the last acknowledged send, with the cursor to echo.
   * Repeated calls before `acknowledge` return the same batch so a failed
   * delivery can be retried with identical stable ids.
   */
  deltaFor(sessionId: string): ConversationDelta {
    const state = this.bySession.get(sessionId);
    if (!state) return emptyDelta();
    const entries = this.pendingEntries(state);
    const deltaIds = new Set(entries.map((entry) => entry.id));
    return {
      entries,
      cursor: state.cursor,
      lastEntryId: entries[entries.length - 1]?.id ?? null,
      // Root authority is client-attested; roots already covered by an
      // acknowledged delta are re-sent here because the trace window cannot
      // preserve root origin. Roots in this delta stay authoritative as
      // root_user entries and are not duplicated.
      retainedUserInstructions: retainedRootInstructions(state.entries, deltaIds),
      // dsh has no compaction source of its own yet; keep the field explicit so
      // a future source maps without wire drift.
      isCompacted: false,
    };
  }

  /**
   * Advances the send watermark after the server accepted a batch and stores
   * the cursor it returned. A batch whose tail was already evicted still moves
   * the marker: every retained entry is newer than that tail and stays pending.
   */
  acknowledge(sessionId: string, delta: ConversationDelta, cursor: string | null): void {
    const state = this.bySession.get(sessionId);
    if (!state) return;
    state.cursor = cursor;
    if (delta.lastEntryId) state.deliveredId = delta.lastEntryId;
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
  }

  clearAll(): void {
    this.bySession.clear();
  }

  private stateFor(session: Session): SessionState {
    const existing = this.bySession.get(session.id);
    if (existing) return existing;
    const state: SessionState = { entries: [], deliveredId: null, cursor: null };
    // A subagent's authority comes from the parent's conversation; forwarding it
    // keeps the root-user instruction visible without inventing new evidence.
    const parentId =
      session.header?.origin === 'subagent' ? session.header.parentSession : undefined;
    const parent = parentId ? this.bySession.get(parentId) : undefined;
    if (parent) state.entries.push(...parent.entries);
    this.bySession.set(session.id, state);
    return state;
  }

  private pendingEntries(state: SessionState): ReviewTranscriptEntry[] {
    if (state.deliveredId === null) return [...state.entries];
    const index = state.entries.findIndex((entry) => entry.id === state.deliveredId);
    // The marker was evicted with the oldest entries; every retained entry is
    // newer than it and therefore still unsent.
    if (index === -1) return [...state.entries];
    return state.entries.slice(index + 1);
  }

  private append(entries: ReviewTranscriptEntry[], entry: ReviewTranscriptEntry): void {
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) {
      entries.splice(0, entries.length - MAX_ENTRIES);
    }
    let total = 0;
    for (const item of entries) total += entrySize(item);
    while (entries.length > 1 && total > MAX_TRANSCRIPT_CHARS) {
      const removed = entries.shift()!;
      total -= entrySize(removed);
    }
  }

  private nextEntryId(): string {
    this.entrySequence += 1;
    return `dsh-entry-${this.entrySequence}`;
  }
}

function emptyDelta(): ConversationDelta {
  return {
    entries: [],
    cursor: null,
    lastEntryId: null,
    retainedUserInstructions: [],
    isCompacted: false,
  };
}

function retainedRootInstructions(
  entries: readonly ReviewTranscriptEntry[],
  deltaIds: ReadonlySet<string>,
): string[] {
  return entries
    .filter(
      (entry): entry is Extract<ReviewTranscriptEntry, { kind: 'user' }> =>
        entry.kind === 'user' && entry.source === 'root_user' && !deltaIds.has(entry.id),
    )
    .slice(-MAX_RETAINED_INSTRUCTIONS)
    .map((entry) => bound(entry.text, MAX_RETAINED_INSTRUCTION_CHARS));
}

/**
 * dsh emits synthetic user-role context (AGENTS.md, skill catalogs, runtime
 * notices). Only a direct human prompt is root authority. The real
 * `user/message` event is the message itself: `content` sits on `data`; the
 * nested `message.content` form is only accepted for older/other shapes.
 * Returns null when the event carries no visible text so an empty placeholder
 * cannot mask the missing-instruction gate.
 */
function userEntry(session: Session, event: SessionEvent): TranscriptEntryDraft | null {
  const data = asRecord(event.data);
  const text =
    textFromContent(data?.content) || textFromContent(recordField(event.data, 'message')?.content);
  if (!text) return null;
  const direct = stringField(asRecord(data?.source), 'kind') === 'user';
  const role = data?.role;
  if (role !== undefined && role !== 'user') return null;
  const source = !direct
    ? 'unknown'
    : session.header?.origin === 'subagent'
      ? 'parent_agent'
      : 'root_user';
  return { kind: 'user', source, text: bound(text, MAX_MESSAGE_CHARS) };
}

function toolNameForCall(
  entries: readonly ReviewTranscriptEntry[],
  callId: string,
): string | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.kind === 'tool_call' && entry.callId === callId) return entry.name;
  }
  return undefined;
}

function entrySize(entry: ReviewTranscriptEntry): number {
  if (entry.kind === 'user' || entry.kind === 'assistant') return entry.text.length;
  if (entry.kind === 'tool_output') return entry.text.length;
  try {
    return JSON.stringify(entry.arguments ?? {}).length;
  } catch {
    return 0;
  }
}

function bound(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(trimmed.length - max);
}
