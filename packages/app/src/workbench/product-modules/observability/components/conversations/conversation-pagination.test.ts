import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '$lib/api/client';
import type { ConversationListItem } from '$lib/api/observability-read-model';
import type { ConversationSummary } from '@provon/observability/trace-summary/read-model';
import { createConversationPagination } from './conversation-pagination.svelte';

const conversation = (key: string) =>
  ({
    key: `conversation:${key}`,
    conversationId: key,
  }) as unknown as ConversationListItem;

const wireConversation = (key: string): ConversationSummary =>
  ({
    conversation_id: key,
    status: 'OK',
    started_at: 100,
    finished_at: 200,
    duration_ms: 100,
    trace_count: 1,
    span_count: 1,
    error_span_count: 0,
    models: [],
    user_ids: [],
    input_preview: 'Fix the failing test',
    output_preview: 'Tests now pass',
    input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    total_tokens: 0,
    total_cost_usd: 0,
    first_ingested_at: 100,
    last_ingested_at: 100,
    updated_at: 100,
  }) as ConversationSummary;

const page = (key: string, nextCursor: string | null = null, limit = 20) => ({
  conversations: [wireConversation(key)],
  pagination: { limit, nextCursor },
});

function setup() {
  const get = vi.fn();
  const pagination = createConversationPagination(() => ({ get }) as unknown as ApiClient);
  pagination.hydrate(
    [conversation('first')],
    { limit: 20, nextCursor: 'cursor-2' },
    { range: '100-200', issue: 'errors' },
  );
  return { get, pagination };
}

describe('conversation pagination', () => {
  it('Next fetches one server page and replaces rows; Previous uses cursor history', async () => {
    const { get, pagination } = setup();
    get
      .mockResolvedValueOnce(page('second', 'cursor-3'))
      .mockResolvedValueOnce(page('first', 'cursor-2'));
    await pagination.changePage(1);
    expect(get).toHaveBeenNthCalledWith(
      1,
      '/conversations',
      expect.objectContaining({ limit: 20, cursor: 'cursor-2', range: '100-200', issue: 'errors' }),
    );
    expect(pagination.conversations.map((row) => row.conversationId)).toEqual(['second']);
    expect(pagination.conversations[0]?.inputPreview).toBe('Fix the failing test');
    expect(pagination.conversations[0]?.outputPreview).toBe('Tests now pass');
    expect(pagination.page).toBe(1);
    await pagination.changePage(0);
    expect(get).toHaveBeenNthCalledWith(
      2,
      '/conversations',
      expect.objectContaining({ cursor: undefined }),
    );
    expect(pagination.page).toBe(0);
  });

  it('retains the current rows and page on failure and allows retrying Next', async () => {
    const { get, pagination } = setup();
    get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page('second'));
    await pagination.changePage(1);
    expect(pagination.page).toBe(0);
    expect(pagination.conversations[0]?.conversationId).toBe('first');
    expect(pagination.nextCursor).toBe('cursor-2');
    expect(pagination.error).toBe('offline');
    await pagination.retry();
    expect(pagination.page).toBe(1);
    expect(pagination.error).toBeNull();
  });

  it('resets to page one when page size or query changes and stops at the end', async () => {
    const { get, pagination } = setup();
    get.mockResolvedValue(page('result'));
    await pagination.changePage(1);
    await pagination.changePageSize(50);
    expect(get).toHaveBeenLastCalledWith(
      '/conversations',
      expect.objectContaining({ limit: 50, cursor: undefined }),
    );
    expect(pagination.page).toBe(0);
    await pagination.load({ range: '300-400', search: 'conv-9', searchType: ['output'] });
    expect(get).toHaveBeenLastCalledWith(
      '/conversations',
      expect.objectContaining({
        range: '300-400',
        search: 'conv-9',
        searchType: 'output',
        cursor: undefined,
      }),
    );
    const calls = get.mock.calls.length;
    await pagination.changePage(1);
    expect(get).toHaveBeenCalledTimes(calls);
  });

  it('ignores stale responses and blocks duplicate page requests while loading', async () => {
    const { get, pagination } = setup();
    let resolveOld!: (value: ReturnType<typeof page>) => void;
    get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const old = pagination.changePage(1);
    await pagination.changePage(1);
    expect(get).toHaveBeenCalledTimes(1);
    pagination.invalidate();
    get.mockResolvedValueOnce(page('new'));
    await pagination.load({ range: '300-400' });
    resolveOld(page('stale'));
    await old;
    expect(pagination.conversations[0]?.conversationId).toBe('new');
  });

  it('restores rows, page size, query and cursor history without refetching', async () => {
    const { get, pagination } = setup();
    get.mockResolvedValueOnce(page('second', 'cursor-3'));
    await pagination.changePage(1);
    const snapshot = JSON.parse(JSON.stringify(pagination.capture()));
    pagination.hydrate([], undefined, {});
    pagination.restore(snapshot);
    expect(pagination.page).toBe(1);
    expect(pagination.conversations[0]?.conversationId).toBe('second');
    expect(pagination.nextCursor).toBe('cursor-3');
    expect(get).toHaveBeenCalledTimes(1);
  });
});
