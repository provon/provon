import { describe, expect, it } from 'vitest';
import { encodeFilterState, type FilterState } from '@provon/observability/list-filter';
import { encodeCustomTimeRange } from '@provon/observability/time-range';
import { readTraceQueryState, writeTraceQueryState } from './trace-query-state';

describe('trace query state', () => {
  it('reads flat route parameters and repeated facets', () => {
    const filterState: FilterState = [
      { type: 'number', column: 'duration_ms', operator: '>=', value: 5000 },
    ];
    const params = new URLSearchParams();
    params.set('range', '30d');
    params.set('q', ' timeout ');
    params.set('scope', 'output');
    params.append('status', 'error');
    params.append('provider', 'openai');
    params.append('provider', 'anthropic');
    params.set('filter', encodeFilterState(filterState));
    expect(readTraceQueryState(params)).toEqual({
      query: 'timeout',
      searchMode: 'output',
      dateRange: '30d',
      facetState: { level: ['error'], provider: ['openai', 'anthropic'] },
      filterState,
    });
  });

  it('writes readable absolute bounds and round-trips the state', () => {
    const startMs = Date.UTC(2026, 8, 1);
    const endMs = Date.UTC(2026, 8, 6, 12);
    const params = new URLSearchParams('unrelated=kept');
    writeTraceQueryState(params, {
      query: 'failed',
      searchMode: 'input',
      dateRange: encodeCustomTimeRange(startMs, endMs),
      facetState: { environment: ['prod'], model: ['gpt-4o', 'gpt-4o'] },
      filterState: [],
    });
    expect(params.get('range')).toBeNull();
    expect(params.get('from')).toBe('2026-09-01T00:00:00.000Z');
    expect(params.get('to')).toBe('2026-09-06T12:00:00.000Z');
    expect(params.getAll('environment')).toEqual(['prod']);
    expect(params.getAll('model')).toEqual(['gpt-4o']);
    expect(params.get('unrelated')).toBe('kept');
    expect(readTraceQueryState(params)).toMatchObject({
      query: 'failed',
      searchMode: 'input',
      dateRange: encodeCustomTimeRange(startMs, endMs),
      facetState: { environment: ['prod'], model: ['gpt-4o'] },
    });
    writeTraceQueryState(params, {
      query: '',
      searchMode: 'all',
      dateRange: '7d',
      facetState: {},
      filterState: [],
    });
    expect(params.toString()).toBe('unrelated=kept&range=7d');
  });

  it('round-trips rule membership as an ordinary filter alongside other conditions', () => {
    const params = new URLSearchParams('issue=guardrails');
    const filterState: FilterState = [
      {
        type: 'arrayOptions',
        column: 'guardrail_rules',
        operator: 'any of',
        value: ['provon.guard.max-completion-tokens'],
      },
      { type: 'number', column: 'duration_ms', operator: '>', value: 100 },
    ];
    writeTraceQueryState(params, {
      query: 'timeout',
      searchMode: 'all',
      dateRange: '7d',
      facetState: {},
      filterState,
    });
    expect(params.has('traceIds')).toBe(false);
    expect(params.has('guardrail')).toBe(false);
    expect(params.get('issue')).toBe('guardrails');
    expect(readTraceQueryState(params)).toMatchObject({ query: 'timeout', filterState });
    writeTraceQueryState(params, {
      ...readTraceQueryState(params),
      filterState: filterState.slice(1),
    });
    expect(readTraceQueryState(params)).toMatchObject({
      query: 'timeout',
      filterState: filterState.slice(1),
    });
  });
});
