import type { SessionEvent } from './dsh-types.js';

/**
 * Canonical record identity for the DeepSeek Harness projection.
 *
 * This mirrors the CLI `transcripts/ids.ts` scheme (a stable record key plus a
 * kind ordinal/item suffix) but is anchored on dsh's committed session event:
 * every `SessionEvent` carries a monotonic `seq` unique within its session. The
 * same functions feed both consumers so a guard delta entry id and the
 * `provon.record.*` attributes on its trace span are literally equal:
 *
 *   ConversationWindow entry id  ==  span `provon.record.item_id`
 *
 * dsh events are already atomic (one event per user/assistant message and per
 * tool call/result), unlike a Claude JSONL line that can contain several
 * parts, so the ordinal is omitted for messages and the kind suffix only
 * disambiguates the paired tool call/result events.
 */

export type DshRecordPart = 'message' | 'tool-call' | 'tool-result' | 'lifecycle';

/** Stable, session-namespaced key of one committed session event. */
export function dshRecordBase(sessionId: string, event: SessionEvent): string {
  return `dsh:${sessionId}:${event.seq}`;
}

/** Canonical item id for one projected event/entry. */
export function dshItemId(sessionId: string, event: SessionEvent, part: DshRecordPart): string {
  const base = dshRecordBase(sessionId, event);
  return part === 'message' ? base : `${base}:${part}`;
}
