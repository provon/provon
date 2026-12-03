import { describe, expect, it } from 'vitest';
import type { ConversationFacts, ToolOperationFact } from './types.js';
import { extractAnswerGrounding } from './answer-grounding.js';

function operation(name: string, value: unknown): ToolOperationFact {
  return { key: name, name, callId: null, call: null, result: null, arguments: null, value };
}
function facts(operations: ToolOperationFact[]): ConversationFacts {
  return { operations, claims: [], statePreconditions: [] };
}

function contradictions(finalAnswer: string, operations: ToolOperationFact[]) {
  return extractAnswerGrounding({ facts: facts(operations), finalAnswer })
    .fieldExistenceContradictions;
}

describe('field-existence grounding replay', () => {
  it('flags a negated claim contradicted by a nested non-empty field', () => {
    const result = contradictions(
      'The cancelled order (#W1154986) does not have a tracking number because it was cancelled before shipment.',
      [
        operation('get_order_details', {
          order_id: 'W1154986',
          status: 'cancelled',
          fulfillments: [{ tracking_id: ['286422338955'], item_ids: ['4238115171'] }],
        }),
      ],
    );
    expect(result).toHaveLength(1);
    expect(result[0]!.fieldPath).toEqual(['fulfillments', 'tracking_id']);
    expect(result[0]!.observedValue).toBe('286422338955');
  });

  it('does not flag when the entity genuinely has no such field', () => {
    const result = contradictions('The order (#W1) does not have a tracking number.', [
      operation('get_order_details', { order_id: 'W1', status: 'cancelled', fulfillments: [] }),
    ]);
    expect(result).toHaveLength(0);
  });

  it('does not flag when the matching field is empty', () => {
    const result = contradictions('The order (#W1) does not have a tracking number.', [
      operation('get_order_details', {
        order_id: 'W1',
        fulfillments: [{ tracking_id: [], item_ids: [] }],
      }),
    ]);
    expect(result).toHaveLength(0);
  });

  it('does not flag an affirmative field claim', () => {
    const result = contradictions('The order (#W1) has a tracking number.', [
      operation('get_order_details', { order_id: 'W1', fulfillments: [{ tracking_id: ['1'] }] }),
    ]);
    expect(result).toHaveLength(0);
  });

  it('does not flag when the observed result describes a different entity', () => {
    const result = contradictions('The order (#W1) does not have a tracking number.', [
      operation('get_order_details', {
        order_id: 'W999',
        fulfillments: [{ tracking_id: ['2'] }],
      }),
    ]);
    expect(result).toHaveLength(0);
  });
});
