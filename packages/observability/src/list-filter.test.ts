import { describe, expect, it } from 'vitest';
import {
  completeFilterState,
  decodeFilterState,
  defaultFilterCondition,
  encodeFilterState,
  evaluateFilterState,
  isFilterConditionComplete,
  type FilterState,
} from './list-filter';

describe('filter state completeness', () => {
  it('treats blank strings and empty option lists as incomplete', () => {
    expect(
      isFilterConditionComplete({
        type: 'string',
        column: 'conversationId',
        operator: 'contains',
        value: '',
      }),
    ).toBe(false);
    expect(
      isFilterConditionComplete({
        type: 'string',
        column: 'conversationId',
        operator: 'contains',
        value: '   ',
      }),
    ).toBe(false);
    expect(
      isFilterConditionComplete({
        type: 'string',
        column: 'conversationId',
        operator: 'contains',
        value: 'conv-1',
      }),
    ).toBe(true);
    expect(
      isFilterConditionComplete({
        type: 'stringOptions',
        column: 'status',
        operator: 'any of',
        value: [],
      }),
    ).toBe(false);
    expect(
      isFilterConditionComplete({
        type: 'arrayOptions',
        column: 'model',
        operator: 'any of',
        value: [],
      }),
    ).toBe(false);
    expect(
      isFilterConditionComplete({
        type: 'arrayOptions',
        column: 'model',
        operator: 'any of',
        value: ['gpt-4o'],
      }),
    ).toBe(true);
    expect(
      isFilterConditionComplete({
        type: 'null',
        column: 'userId',
        operator: 'is null',
        value: null,
      }),
    ).toBe(true);
    expect(
      isFilterConditionComplete({
        type: 'number',
        column: 'duration_ms',
        operator: '>',
        value: null,
      }),
    ).toBe(false);
    expect(
      isFilterConditionComplete({
        type: 'number',
        column: 'duration_ms',
        operator: '>',
        value: 0,
      }),
    ).toBe(true);
    expect(
      isFilterConditionComplete({
        type: 'datetime',
        column: 'started_at',
        operator: '>',
        value: null,
      }),
    ).toBe(false);
  });

  it('starts freshly added numeric and date conditions unfilled', () => {
    const numberCondition = defaultFilterCondition({ id: 'duration_ms', type: 'number' });
    const datetimeCondition = defaultFilterCondition({ id: 'started_at', type: 'datetime' });

    expect(numberCondition).toEqual({
      type: 'number',
      column: 'duration_ms',
      operator: '=',
      value: null,
    });
    expect(datetimeCondition).toEqual({
      type: 'datetime',
      column: 'started_at',
      operator: '>',
      value: null,
    });
    expect(isFilterConditionComplete(numberCondition)).toBe(false);
    expect(isFilterConditionComplete(datetimeCondition)).toBe(false);
    expect(encodeFilterState([numberCondition])).toBe('');
    expect(evaluateFilterState([numberCondition], () => 0)).toBe(true);
  });

  it('drops incomplete conditions when encoding and evaluating', () => {
    const state: FilterState = [
      { type: 'string', column: 'conversationId', operator: 'contains', value: '' },
      { type: 'arrayOptions', column: 'model', operator: 'any of', value: ['gpt-4o'] },
    ];

    expect(completeFilterState(state)).toEqual([state[1]]);
    expect(encodeFilterState(state)).toBe(JSON.stringify([state[1]]));
    expect(decodeFilterState(encodeFilterState(state))).toEqual([state[1]]);
    expect(evaluateFilterState(state, (column) => (column === 'model' ? ['gpt-4o'] : ''))).toBe(
      true,
    );
    expect(evaluateFilterState(state, (column) => (column === 'model' ? ['claude'] : ''))).toBe(
      false,
    );
  });

  it('encodes an empty string when no condition is complete', () => {
    expect(
      encodeFilterState([{ type: 'string', column: 'conversationId', operator: '=', value: '' }]),
    ).toBe('');
  });
});
