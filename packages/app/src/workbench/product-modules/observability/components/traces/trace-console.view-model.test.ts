import { describe, expect, it } from 'vitest';
import type { TraceListItem } from '$lib/api/observability-read-model';
import {
  buildTraceFacets,
  traceFacetStateToFilterState,
  traceFilterValue,
  traceFilterStateForApi,
  traceConsoleViewState,
  tracesToRows,
} from './trace-console.view-model';

describe('trace console view model', () => {
  it('keeps the interactive console mounted while filters refresh', () => {
    expect(
      traceConsoleViewState({
        loading: true,
        traceCount: 24,
        showFilters: true,
        hasActiveFilters: true,
      }),
    ).toBe('data');
    expect(
      traceConsoleViewState({
        loading: true,
        traceCount: 0,
        showFilters: true,
        hasActiveFilters: false,
      }),
    ).toBe('data');
    expect(
      traceConsoleViewState({
        loading: false,
        traceCount: 0,
        showFilters: false,
        hasActiveFilters: true,
      }),
    ).toBe('data');
  });

  it('uses loading and empty views only before an interactive console exists', () => {
    expect(
      traceConsoleViewState({
        loading: true,
        traceCount: 0,
        showFilters: false,
        hasActiveFilters: false,
      }),
    ).toBe('loading');
    expect(
      traceConsoleViewState({
        loading: false,
        traceCount: 0,
        showFilters: false,
        hasActiveFilters: false,
      }),
    ).toBe('empty');
  });

  it('leaves missing trace users empty for table rendering', () => {
    const rows = tracesToRows([traceSummary({ traceId: 'trace_without_user' })]);

    expect(rows[0]?.userId).toBe('');
  });

  it('leaves uninstrumented trace users empty for table rendering', () => {
    const rows = tracesToRows([
      traceSummary({
        traceId: 'trace_uninstrumented',
        userId: null,
        userHash: null,
      }),
    ]);

    expect(rows[0]?.userId).toBe('');
    expect(rows[0]?.searchable).not.toContain('anonymous / uninstrumented');
    expect(
      buildTraceFacets(rows)
        .find((facet) => facet.id === 'userId')
        ?.options.map((option) => option.value),
    ).toEqual([]);
  });

  it('keeps instrumented trace user labels', () => {
    const rows = tracesToRows([
      traceSummary({
        traceId: 'trace_user',
        userId: 'user_grace',
        userHash: null,
      }),
    ]);

    expect(rows[0]?.userId).toBe('user_grace');
    expect(rows[0]?.searchable).toContain('user_grace');
  });

  it('uses the normalized user and conversation ids from the trace summary', () => {
    const rows = tracesToRows([
      traceSummary({
        traceId: 'trace_multi_entity',
        userId: 'user_grace',
        conversationId: 'seed-loop-alpha',
      }),
    ]);

    expect(rows[0]?.userId).toBe('user_grace');
    expect(rows[0]?.userDetailIds).toEqual(['user_grace']);
    expect(rows[0]?.conversationId).toBe('seed-loop-alpha');
    expect(rows[0]?.conversationDetailIds).toEqual(['seed-loop-alpha']);
    expect(traceFilterValue(rows[0]!, 'userId')).toEqual(['user_grace']);
    expect(traceFilterValue(rows[0]!, 'conversationId')).toEqual(['seed-loop-alpha']);
  });

  it('serializes user facets as structured trace API filters', () => {
    const facetFilters = traceFacetStateToFilterState({
      level: ['error'],
      userId: ['user_ada'],
      environment: ['prod'],
    });
    const params = traceFilterStateForApi(facetFilters.filters);

    expect(facetFilters.level).toEqual(['error']);
    expect(JSON.parse(params.filter ?? '')).toEqual([
      { type: 'stringOptions', column: 'userId', operator: 'any of', value: ['user_ada'] },
      { type: 'arrayOptions', column: 'environment', operator: 'any of', value: ['prod'] },
    ]);
  });

  it('exposes rule membership through existing facets, accessor and filter encoding', () => {
    const rows = tracesToRows([
      traceSummary({ guardrailRules: ['provon.guard.pii', 'provon.guard.tool-call-denylist'] }),
    ]);
    expect(traceFilterValue(rows[0]!, 'guardrail_rules')).toEqual([
      'provon.guard.pii',
      'provon.guard.tool-call-denylist',
    ]);
    expect(
      buildTraceFacets(rows)
        .find((facet) => facet.id === 'guardrail_rules')
        ?.options.map((option) => option.value),
    ).toEqual(['provon.guard.pii', 'provon.guard.tool-call-denylist']);
    const filters = traceFacetStateToFilterState({ guardrail_rules: ['provon.guard.pii'] }).filters;
    expect(JSON.parse(traceFilterStateForApi(filters).filter!)).toEqual([
      {
        type: 'arrayOptions',
        column: 'guardrail_rules',
        operator: 'any of',
        value: ['provon.guard.pii'],
      },
    ]);
  });

  it('uses the scoped user as the trace API fallback filter', () => {
    const facetFilters = traceFacetStateToFilterState({}, { fallbackUserId: 'user_ada' });
    const params = traceFilterStateForApi(facetFilters.filters);

    expect(JSON.parse(params.filter ?? '')).toEqual([
      { type: 'stringOptions', column: 'userId', operator: 'any of', value: ['user_ada'] },
    ]);
  });
});

function traceSummary(overrides: Partial<TraceListItem>): TraceListItem {
  return {
    key: 'trace_1',
    traceId: 'trace_1',
    rootSpanId: 'span_1',
    rootSpanName: 'turn 1 orchestrate',
    startedAt: 1,
    durationMs: 1,
    spanCount: 1,
    errorSpanCount: 0,
    status: 'ok',
    userId: null,
    userHash: null,
    conversationId: null,
    environments: ['staging'],
    types: ['inference'],
    models: ['gpt-test'],
    providers: [],
    agents: [],
    workflows: [],
    guardrailRules: [],
    inputTokens: 3,
    outputTokens: 5,
    reasoningOutputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    totalTokens: 8,
    totalCost: 0,
    inputPreview: 'hello input',
    outputPreview: 'hello output',
    firstIngestedAt: 1,
    lastIngestedAt: 2,
    updatedAt: 2,
    ...overrides,
  };
}
