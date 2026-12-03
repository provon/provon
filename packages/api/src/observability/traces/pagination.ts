import type { Context } from 'hono';
import type { ConversationTraceCursor } from '@provon/observability/conversation/trace-snapshot';
import type { ConversationTrajectoryCursor } from '@provon/observability/conversation/trajectory-read-model';
import { isResponse } from '../../auth/request-authorization.js';
import type {
  ConversationListCursor,
  ConversationSummary,
  ObservedUserListCursor,
  ObservedUserSummary,
  TraceListCursor,
  TraceSummary,
} from '@provon/observability/trace-summary/query-service';

/**
 * Keyset pagination cursors for the trace listing endpoints.
 *
 * Every cursor is `<position>\t<url-encoded id>`. The typed wrappers below only
 * rename the two fields to match what each store expects, so the wire format
 * stays identical across trace, conversation, user and span listings.
 */

export function encodeListCursor(position: number, id: string): string {
  return `${Math.floor(position)}\t${encodeURIComponent(id)}`;
}

function parseListCursor(
  c: Context,
  raw: string | undefined,
  label: string,
): { position: number; id: string } | Response | null {
  const value = raw?.trim();
  if (!value) return null;
  const separator = value.indexOf('\t');
  if (separator <= 0) return invalidCursor(c, label);
  const position = Number(value.slice(0, separator));
  const rawId = value.slice(separator + 1);
  if (!Number.isFinite(position) || rawId.length === 0) return invalidCursor(c, label);
  const id = decodePathPart(rawId);
  return id.length > 0 ? { position: Math.floor(position), id } : invalidCursor(c, label);
}

function invalidCursor(c: Context, label: string): Response {
  return c.json({ error: `invalid ${label}` }, 400);
}

/** Tolerates already-decoded values rather than failing the request. */
export function decodePathPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseTraceListCursor(
  c: Context,
  raw: string | undefined,
): TraceListCursor | Response | null {
  const decoded = parseListCursor(c, raw, 'trace cursor');
  if (!decoded || isResponse(decoded)) return decoded;
  return { startedAt: decoded.position, traceId: decoded.id };
}

export function parseConversationListCursor(
  c: Context,
  raw: string | undefined,
): ConversationListCursor | Response | null {
  const decoded = parseListCursor(c, raw, 'conversation cursor');
  if (!decoded || isResponse(decoded)) return decoded;
  return { startedAt: decoded.position, conversationId: decoded.id };
}

export function parseObservedUserListCursor(
  c: Context,
  raw: string | undefined,
): ObservedUserListCursor | Response | null {
  const decoded = parseListCursor(c, raw, 'user cursor');
  if (!decoded || isResponse(decoded)) return decoded;
  return { lastSeenAt: decoded.position, userId: decoded.id };
}

export function parseConversationTraceCursor(
  c: Context,
  raw: string | undefined,
): ConversationTraceCursor | Response | null {
  const decoded = parseListCursor(c, raw, 'conversation observation cursor');
  if (!decoded || isResponse(decoded)) return decoded;
  return { startedAt: decoded.position, traceId: decoded.id };
}

export function parseTraceSpanCursor(
  c: Context,
  raw: string | undefined,
): { startMs: number; spanId: string } | Response | null {
  const decoded = parseListCursor(c, raw, 'trace span cursor');
  if (!decoded || isResponse(decoded)) return decoded;
  return { startMs: decoded.position, spanId: decoded.id };
}

export function encodeConversationTraceCursor(cursor: ConversationTraceCursor): string {
  return encodeListCursor(cursor.startedAt, cursor.traceId);
}

export function encodeConversationTrajectoryCursor(cursor: ConversationTrajectoryCursor): string {
  return [
    cursor.direction,
    String(Math.floor(cursor.startedAt)),
    encodeURIComponent(cursor.traceId),
    encodeURIComponent(cursor.spanId),
  ].join('\t');
}

export function parseConversationTrajectoryCursor(
  c: Context,
  raw: string | undefined,
): ConversationTrajectoryCursor | Response | null {
  const value = raw?.trim();
  if (!value) return null;
  const [direction, startedAtRaw, traceIdRaw, spanIdRaw, ...rest] = value.split('\t');
  const startedAt = Number(startedAtRaw);
  if (
    rest.length > 0 ||
    (direction !== 'before' && direction !== 'after') ||
    !Number.isFinite(startedAt) ||
    !traceIdRaw ||
    !spanIdRaw
  ) {
    return invalidCursor(c, 'conversation trajectory cursor');
  }
  return {
    direction,
    startedAt: Math.floor(startedAt),
    traceId: decodePathPart(traceIdRaw),
    spanId: decodePathPart(spanIdRaw),
  };
}

export function traceCursorForRow(row: TraceSummary): string {
  return encodeListCursor(row.started_at, row.trace_id);
}

export function conversationCursorForRow(row: ConversationSummary): string {
  return encodeListCursor(row.started_at, row.conversation_id);
}

export function observedUserCursorForRow(row: ObservedUserSummary): string {
  return encodeListCursor(row.last_seen_at, row.user_id);
}

/**
 * Wraps a page of rows with its pagination envelope.
 *
 * Callers over-fetch by one row; the extra row is what proves there is a next
 * page and is dropped from the response.
 */
export function pageResponse<Key extends string, Row>(
  key: Key,
  rows: Row[],
  limit: number,
  cursorForRow: (row: Row) => string,
): Record<Key, Row[]> & { pagination: { limit: number; nextCursor: string | null } } {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows.at(-1);
  return {
    [key]: pageRows,
    pagination: {
      limit,
      nextCursor: hasMore && lastRow ? cursorForRow(lastRow) : null,
    },
  } as Record<Key, Row[]> & { pagination: { limit: number; nextCursor: string | null } };
}
