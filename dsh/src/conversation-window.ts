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
 */

export type ReviewTranscriptEntry =
  | { kind: 'user'; source: 'root_user' | 'parent_agent' | 'automation' | 'unknown'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool_call'; callId?: string; name: string; arguments?: unknown }
  | { kind: 'tool_output'; callId: string; text: string; isError?: boolean };

export interface ReviewConversation {
  transcript: ReviewTranscriptEntry[];
  retained_user_instructions: string[];
  is_compacted: boolean;
  transcript_truncated: boolean;
}

/**
 * Wire form of the review window. Transcript entries use the evaluation
 * endpoint's `snake_case` field names; the in-memory entries keep their domain
 * names so the window stays separate from serialization.
 */
export function wireReviewConversation(conversation: ReviewConversation): Record<string, unknown> {
  return {
    transcript: conversation.transcript.map(wireReviewEntry),
    retained_user_instructions: conversation.retained_user_instructions,
    is_compacted: conversation.is_compacted,
    transcript_truncated: conversation.transcript_truncated,
  };
}

function wireReviewEntry(entry: ReviewTranscriptEntry): Record<string, unknown> {
  if (entry.kind === 'user') {
    return { kind: 'user', source: entry.source, text: entry.text };
  }
  if (entry.kind === 'assistant') {
    return { kind: 'assistant', text: entry.text };
  }
  if (entry.kind === 'tool_call') {
    return {
      kind: 'tool_call',
      ...(entry.callId ? { call_id: entry.callId } : {}),
      name: entry.name,
      ...(entry.arguments !== undefined ? { arguments: entry.arguments } : {}),
    };
  }
  return {
    kind: 'tool_output',
    call_id: entry.callId,
    text: entry.text,
    ...(entry.isError ? { is_error: true } : {}),
  };
}

const MAX_ENTRIES = 32;

const MAX_MESSAGE_CHARS = 4_000;

const MAX_TOOL_OUTPUT_CHARS = 1_000;

const MAX_TRANSCRIPT_CHARS = 12_000;

export class ConversationWindow {
  private readonly bySession = new Map<string, ReviewTranscriptEntry[]>();
  private readonly truncated = new Set<string>();

  handle(session: Session, event: SessionEvent): void {
    const entries = this.entriesFor(session);
    switch (event.type) {
      case 'user/message': {
        const entry = userEntry(session, event);
        // An empty message carries no authority and must not become a
        // placeholder root instruction that masks the missing-instruction gap.
        if (entry) this.append(entries, session.id, entry);
        break;
      }
      case 'assistant/message': {
        const message = recordField(event.data, 'message');
        const text = textFromContent(message?.content);
        if (text)
          this.append(entries, session.id, {
            kind: 'assistant',
            text: bound(text, MAX_MESSAGE_CHARS),
          });
        break;
      }
      case 'tool/call': {
        const name = stringField(event.data, 'name');
        if (!name) break;
        const callId = stringField(event.data, 'callId');
        this.append(entries, session.id, {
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
        this.append(entries, session.id, {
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

  /** `null` when nothing has been observed, so the review reports not_evaluated. */
  reviewFor(sessionId: string): ReviewConversation | null {
    const entries = this.bySession.get(sessionId);
    if (!entries || entries.length === 0) return null;
    return {
      transcript: entries,
      retained_user_instructions: [],
      is_compacted: false,
      transcript_truncated: this.truncated.has(sessionId),
    };
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
    this.truncated.delete(sessionId);
  }

  clearAll(): void {
    this.bySession.clear();
    this.truncated.clear();
  }

  private entriesFor(session: Session): ReviewTranscriptEntry[] {
    const existing = this.bySession.get(session.id);
    if (existing) return existing;
    const created: ReviewTranscriptEntry[] = [];
    // A subagent's authority comes from the parent's conversation; forwarding it
    // keeps the root-user instruction visible without inventing new evidence.
    const parentId =
      session.header?.origin === 'subagent' ? session.header.parentSession : undefined;
    const parent = parentId ? this.bySession.get(parentId) : undefined;
    if (parent) created.push(...parent);
    this.bySession.set(session.id, created);
    return created;
  }

  private append(
    entries: ReviewTranscriptEntry[],
    sessionId: string,
    entry: ReviewTranscriptEntry,
  ): void {
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) {
      entries.splice(0, entries.length - MAX_ENTRIES);
      this.truncated.add(sessionId);
    }
    let total = 0;
    for (const item of entries) total += entrySize(item);
    while (entries.length > 1 && total > MAX_TRANSCRIPT_CHARS) {
      const removed = entries.shift()!;
      total -= entrySize(removed);
      this.truncated.add(sessionId);
    }
  }
}

/**
 * dsh emits synthetic user-role context (AGENTS.md, skill catalogs, runtime
 * notices). Only a direct human prompt is root authority. The real
 * `user/message` event is the message itself: `content` sits on `data`; the
 * nested `message.content` form is only accepted for older/other shapes.
 * Returns null when the event carries no visible text so an empty placeholder
 * cannot mask the missing-instruction gate.
 */
function userEntry(session: Session, event: SessionEvent): ReviewTranscriptEntry | null {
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
