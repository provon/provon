import { describe, expect, it } from 'vitest';
import type { FilterState } from '@provon/observability/list-filter';
import { defaultTimeRange } from '@provon/observability/time-range';
import { activeFilterCount, buildActiveFilterSummaries } from './filter-model';

describe('filter-model active summaries', () => {
  it('ignores incomplete typed conditions while keeping removal indexes stable', () => {
    const filterState: FilterState = [
      { type: 'string', column: 'conversationId', operator: 'contains', value: '' },
      { type: 'number', column: 'duration_ms', operator: '>', value: 100 },
      { type: 'number', column: 'duration_ms', operator: '<', value: null },
    ];

    expect(
      activeFilterCount({
        query: '',
        dateRange: defaultTimeRange,
        facetState: {},
        filterState,
      }),
    ).toBe(1);
    expect(
      buildActiveFilterSummaries({
        query: '',
        dateRange: defaultTimeRange,
        facetState: {},
        facets: [],
        filterState,
        filterColumns: [
          {
            id: 'conversationId',
            label: 'Conversation ID',
            type: 'string',
            param: 'conversationId',
          },
          { id: 'duration_ms', label: 'Duration (ms)', type: 'number', param: 'duration_ms' },
        ],
      }),
    ).toEqual([
      {
        id: 'condition:1',
        kind: 'condition',
        conditionIndex: 1,
        label: 'Duration (ms)',
        value: '> 100',
      },
    ]);
  });
});
