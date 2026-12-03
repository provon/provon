import { listConversationTraces } from '$lib/api/traces';
import type { ApiClient } from '$lib/api/client';
import type { ConversationTraceSnapshot } from '@provon/observability/conversation/trace-snapshot';

export const CONVERSATION_DETAIL_PAGE_SIZE = 50;

export function splitConversationKey(id: string): ['conversation' | 'trace', string] {
  if (id.startsWith('conversation:')) return ['conversation', id.slice('conversation:'.length)];
  if (id.startsWith('trace:')) return ['trace', id.slice('trace:'.length)];
  return ['trace', id];
}

export async function loadConversationTracePage(
  client: ApiClient,
  conversationId: string,
  cursor: string | null = null,
): Promise<{
  traces: ConversationTraceSnapshot[];
  hasMore: boolean;
  nextCursor: string | null;
}> {
  const page = await listConversationTraces(client, conversationId, {
    limit: CONVERSATION_DETAIL_PAGE_SIZE,
    cursor,
  });
  const nextCursor = page.pagination?.nextCursor ?? null;
  return {
    traces: page.traces,
    hasMore: Boolean(nextCursor),
    nextCursor,
  };
}
