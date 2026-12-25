import { describe, expect, it } from 'vitest';
import type { ConversationListItem } from '$lib/api/observability-read-model';
import {
  applyConversationFilters,
  buildConversationFacets,
  conversationColumns,
  conversationFacetStateToFilterState,
  conversationFacetStateToTraceStatsQuery,
  conversationConsoleViewState,
  conversationFilterColumns,
  conversationFilterStateForApi,
  conversationsToRows,
  defaultVisibleConversationColumns,
} from './conversation-console.view-model';

function conversation(overrides: Partial<ConversationListItem> = {}): ConversationListItem {
  return {
    key: 'conversation:c-1',
    conversationId: 'c-1',
    status: 'ok',
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_010_000,
    durationMs: 10_000,
    totalCostUsd: 0.25,
    totalTokens: 900,
    inputTokens: 600,
    outputTokens: 300,
    reasoningOutputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    traceCount: 3,
    spanCount: 12,
    errorSpanCount: 0,
    models: ['gpt-4o'],
    userIds: ['user-1'],
    inputPreview: 'Fix the failing test',
    outputPreview: 'Tests now pass',
    firstIngestedAt: null,
    lastIngestedAt: null,
    updatedAt: null,
    ...overrides,
  };
}

describe('conversation console view-model', () => {
  it('shapes a conversation into a session row', () => {
    const [row] = conversationsToRows([conversation()]);

    expect(row).toMatchObject({
      key: 'conversation:c-1',
      conversationId: 'c-1',
      traceCount: 3,
      spanCount: 12,
      cost: 0.25,
      totalTokens: 900,
      modelId: 'gpt-4o',
      userId: 'user-1',
      statusMessage: 'OK',
      input: 'Fix the failing test',
      output: 'Tests now pass',
    });
    expect(row!.searchable).toContain('c-1');
    expect(row!.searchable).toContain('user-1');
    expect(row!.searchable).toContain('fix the failing test');
    expect(row!.searchable).toContain('tests now pass');
  });

  it('reports the error span count in the status message', () => {
    const [row] = conversationsToRows([conversation({ status: 'error', errorSpanCount: 2 })]);

    expect(row!.statusMessage).toBe('2 error span(s)');
  });

  it('exposes turns, session id, and input/output previews as default columns without trace-only columns', () => {
    const columns = defaultVisibleConversationColumns();

    expect(columns.slice(0, 3)).toEqual(['conversationId', 'input', 'output']);
    expect(columns).toContain('conversationId');
    expect(columns).toContain('traceCount');
    expect(columns).not.toContain('traceId');
    expect(columns).not.toContain('name');
    expect(conversationColumns.find((column) => column.id === 'input')).toMatchObject({
      label: 'Input',
      defaultVisible: true,
      size: 320,
    });
    expect(conversationColumns.find((column) => column.id === 'output')).toMatchObject({
      label: 'Output',
      defaultVisible: true,
      size: 320,
    });
  });

  it('builds facets from the rows it is given', () => {
    const rows = conversationsToRows([
      conversation(),
      conversation({
        key: 'conversation:c-2',
        conversationId: 'c-2',
        models: ['claude-sonnet'],
        userIds: ['user-2'],
      }),
    ]);
    const facets = buildConversationFacets(rows);
    const modelFacet = facets.find((facet) => facet.id === 'model');

    expect(modelFacet?.options.map((option) => option.value)).toEqual(['claude-sonnet', 'gpt-4o']);
    expect(modelFacet?.match(rows[0]!, ['gpt-4o'])).toBe(true);
    expect(modelFacet?.match(rows[0]!, ['claude-sonnet'])).toBe(false);
  });

  it('filters rows by query and facet selection', () => {
    const rows = conversationsToRows([
      conversation(),
      conversation({ key: 'conversation:c-2', conversationId: 'c-2', models: ['claude-sonnet'] }),
    ]);
    const facets = buildConversationFacets(rows);

    const byQuery = applyConversationFilters(rows, {
      query: 'c-2',
      dateRange: '',
      facetState: {},
      facets,
    });
    expect(byQuery.map((row) => row.conversationId)).toEqual(['c-2']);

    const byFacet = applyConversationFilters(rows, {
      query: '',
      dateRange: '',
      facetState: { model: ['gpt-4o'] },
      facets,
    });
    expect(byFacet.map((row) => row.conversationId)).toEqual(['c-1']);
  });

  it('scopes the API filter to the console user when the user has not filtered by user', () => {
    const scoped = conversationFilterStateForApi([], { fallbackUserId: 'user-1' });
    expect(scoped.filter).toBeDefined();
    expect(scoped.filter).toContain('user-1');
    expect(scoped.filter).toContain('arrayOptions');

    const explicit = conversationFilterStateForApi(
      [{ type: 'arrayOptions', column: 'userId', operator: 'any of', value: ['user-9'] }],
      { fallbackUserId: 'user-1' },
    );
    expect(explicit.filter).toContain('user-9');
    expect(explicit.filter).not.toContain('user-1');
  });

  it('maps the status facet onto the conversation status column', () => {
    const { filters } = conversationFacetStateToFilterState({ level: ['error'] });

    expect(filters).toEqual([
      { type: 'stringOptions', column: 'status', operator: 'any of', value: ['ERROR'] },
    ]);
  });

  it('maps conversation facets onto the trace-stats query shape', () => {
    const query = conversationFacetStateToTraceStatsQuery({
      level: ['error'],
      model: ['gpt-4o'],
      userId: ['user-1'],
    });

    expect(query.level).toEqual(['error']);
    expect(query.filters).toEqual([
      { type: 'arrayOptions', column: 'model', operator: 'any of', value: ['gpt-4o'] },
      { type: 'stringOptions', column: 'userId', operator: 'any of', value: ['user-1'] },
    ]);
  });

  it('offers a text condition for conversation IDs instead of an option picker', () => {
    const conversationId = conversationFilterColumns.find(
      (column) => column.id === 'conversationId',
    );

    expect(conversationId?.type).toBe('string');
  });

  it('keeps existing rows while loading and swaps settled empty results to the empty state', () => {
    expect(conversationConsoleViewState({ loading: false, conversationCount: 0 })).toBe('empty');
    expect(conversationConsoleViewState({ loading: true, conversationCount: 0 })).toBe('loading');
    expect(conversationConsoleViewState({ loading: true, conversationCount: 20 })).toBe('data');
    expect(conversationConsoleViewState({ loading: false, conversationCount: 20 })).toBe('data');
  });
});
