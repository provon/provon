import { describe, expect, it } from 'vitest';
import {
  CONVERSATION_FILTER_COLUMNS,
  TRACE_FILTER_COLUMNS,
  parseFilterConditions,
} from './filters.js';

describe('parseFilterConditions', () => {
  it('accepts supported trace conditions and de-duplicates option values', () => {
    const parsed = parseFilterConditions(
      [
        {
          type: 'arrayOptions',
          column: 'guardrail_rules',
          operator: 'any of',
          value: ['provon.guard.pii', 'provon.guard.pii'],
        },
        { type: 'number', column: 'duration_ms', operator: '>', value: 1_000 },
        {
          type: 'stringOptions',
          column: 'conversationId',
          operator: 'any of',
          value: ['cnv_1'],
        },
      ],
      TRACE_FILTER_COLUMNS,
    );

    expect(parsed).toEqual({
      conditions: [
        {
          type: 'arrayOptions',
          column: 'guardrail_rules',
          operator: 'any of',
          value: ['provon.guard.pii'],
        },
        { type: 'number', column: 'duration_ms', operator: '>', value: 1_000 },
        {
          type: 'stringOptions',
          column: 'conversationId',
          operator: 'any of',
          value: ['cnv_1'],
        },
      ],
    });
  });

  it('rejects unknown columns, including prototype names, and invalid operators', () => {
    expect(
      parseFilterConditions(
        [{ type: 'number', column: 'not_a_column', operator: '>', value: 1 }],
        TRACE_FILTER_COLUMNS,
      ),
    ).toContain('Unsupported filter column');

    expect(
      parseFilterConditions(
        [{ type: 'number', column: 'toString', operator: '>', value: 1 }],
        TRACE_FILTER_COLUMNS,
      ),
    ).toContain('Unsupported filter column');

    expect(
      parseFilterConditions(
        [{ type: 'number', column: 'duration_ms', operator: 'contains', value: 1 }],
        TRACE_FILTER_COLUMNS,
      ),
    ).toContain('operator is not valid');

    expect(
      parseFilterConditions(
        [{ type: 'number', column: 'model', operator: '>', value: 1 }],
        TRACE_FILTER_COLUMNS,
      ),
    ).toContain('type must be "arrayOptions"');
  });

  it('validates values and the conversation column catalog', () => {
    expect(
      parseFilterConditions(
        [{ type: 'arrayOptions', column: 'model', operator: 'any of', value: [] }],
        CONVERSATION_FILTER_COLUMNS,
      ),
    ).toContain('value does not match');

    expect(
      parseFilterConditions(
        [{ type: 'number', column: 'span_count', operator: '>=', value: 2 }],
        CONVERSATION_FILTER_COLUMNS,
      ),
    ).toEqual({
      conditions: [{ type: 'number', column: 'span_count', operator: '>=', value: 2 }],
    });

    expect(parseFilterConditions(undefined, TRACE_FILTER_COLUMNS)).toEqual({ conditions: [] });
    expect(parseFilterConditions('nope', TRACE_FILTER_COLUMNS)).toContain('must be an array');
  });
});
