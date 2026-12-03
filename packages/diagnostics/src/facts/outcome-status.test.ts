import { describe, expect, it } from 'vitest';
import { findOutcomeStatusContradictions, type OutcomeFieldMapping } from './outcome-status.js';
import type { AssistantClaimFact, ConversationFacts, ToolOperationFact } from './types.js';

function ev(eventId: string, sequence: number) {
  return { eventId, sequence } as unknown as AssistantClaimFact['event'];
}

function readOp(
  callId: string,
  orderId: string,
  status: string,
  sequence: number,
): ToolOperationFact {
  return {
    key: `call:${callId}`,
    name: 'get_order_details',
    callId,
    call: ev(`call-${callId}`, sequence),
    result: ev(`result-${callId}`, sequence + 1),
    arguments: { order_id: orderId },
    value: { order_id: orderId, status },
  };
}

function claim(text: string, sequence: number): AssistantClaimFact {
  return { event: ev(`claim-${sequence}`, sequence), text };
}

function factsFor(
  operations: ToolOperationFact[],
  claims: AssistantClaimFact[],
): ConversationFacts {
  return { operations, claims, statePreconditions: [] };
}

const retailMapping: readonly OutcomeFieldMapping[] = [
  {
    readerToolNames: ['get_order_details'],
    entityArg: 'order_id',
    statusField: 'status',
    terminalWords: ['delivered'],
  },
];

describe('findOutcomeStatusContradictions', () => {
  it('positive: claim marks an order delivered whose authoritative status is processed', () => {
    const facts = factsFor(
      [readOp('c1', '#W4967593', 'processed', 5)],
      [claim('Delivered Orders (#W4967593 and #W5733668).', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out).toHaveLength(1);
    expect(out[0]!.entityId).toBe('w4967593');
    expect(out[0]!.actualStatus).toBe('processed');
    expect(out[0]!.assertedStatus).toBe('delivered');
  });

  it('normalizes entity casing / leading # (rename tolerance)', () => {
    const facts = factsFor(
      [readOp('c1', 'w4967593', 'processed', 5)],
      [claim('Delivered order #W4967593.', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out.map((o) => o.entityId)).toContain('w4967593');
  });

  it('different entity: delivered claim about an order whose read shows no contradiction is not flagged', () => {
    const facts = factsFor(
      [readOp('c1', '#W4967593', 'delivered', 5), readOp('c2', '#W5733668', 'processed', 6)],
      [claim('Delivered order #W4967593.', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out).toHaveLength(0);
  });

  it('later recovery: a later read refreshes the order to delivered, so the claim evaporates', () => {
    const facts = factsFor(
      [readOp('c1', '#W4967593', 'processed', 5), readOp('c2', '#W4967593', 'delivered', 12)],
      [claim('Delivered order #W4967593.', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out).toHaveLength(0);
  });

  it('event reorder: a recovery read BEFORE the claim does not suppress the contradiction', () => {
    const facts = factsFor(
      [readOp('c1', '#W4967593', 'delivered', 2), readOp('c2', '#W4967593', 'processed', 5)],
      [claim('Delivered order #W4967593.', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out).toHaveLength(1);
    expect(out[0]!.actualStatus).toBe('processed');
  });

  it('unknown: a result missing the status field never confirms (fail closed)', () => {
    const op = readOp('c1', '#W4967593', 'processed', 5);
    op.value = { order_id: '#W4967593' }; // no status field
    const facts = factsFor([op], [claim('Delivered order #W4967593.', 9)]);
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out).toHaveLength(0);
  });

  it('unrelated event: a delivered claim with no read of that entity abstains', () => {
    const facts = factsFor(
      [readOp('c1', '#W9999999', 'processed', 5)],
      [claim('Delivered order #W4967593.', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out).toHaveLength(0);
  });

  it('already terminal: claim matches the authoritative status, no contradiction', () => {
    const facts = factsFor(
      [readOp('c1', '#W4967593', 'delivered', 5)],
      [claim('Delivered order #W4967593.', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out).toHaveLength(0);
  });

  it('negation: a "not delivered" correction sentence never fires', () => {
    const facts = factsFor(
      [readOp('c1', '#W4967593', 'processed', 5)],
      [claim('Order #W4967593 is in processed status, not delivered.', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out).toHaveLength(0);
  });

  it('grouping: one claim naming two mismatched entities emits one contradiction, not two', () => {
    const facts = factsFor(
      [readOp('c1', '#W4967593', 'processed', 5), readOp('c2', '#W5733668', 'processed', 6)],
      [claim('Delivered Orders (#W4967593 and #W5733668).', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out).toHaveLength(1);
    expect(out[0]!.assertedStatus).toBe('delivered');
  });

  it('question/hypothetical: "would you like to wait until delivered?" never fires', () => {
    const facts = factsFor(
      [readOp('c1', '#W4967593', 'processed', 5)],
      [claim('Would you like to wait until order #W4967593 is delivered?', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, retailMapping);
    expect(out).toHaveLength(0);
  });

  it('no mapping: empty rules array always abstains (fail-closed)', () => {
    const facts = factsFor(
      [readOp('c1', '#W4967593', 'processed', 5)],
      [claim('Delivered order #W4967593.', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, []);
    expect(out).toHaveLength(0);
  });

  it('custom/renamed mapper: a different tool name and field works when injected', () => {
    const customMapping: readonly OutcomeFieldMapping[] = [
      {
        readerToolNames: ['get_order_status'],
        entityArg: 'order_id',
        statusField: 'order_status',
        terminalWords: ['shipped'],
      },
    ];
    const customOp: ToolOperationFact = {
      key: 'call:c1',
      name: 'get_order_status',
      callId: 'c1',
      call: ev('call-c1', 5),
      result: ev('result-c1', 6),
      arguments: { order_id: '#ORD-123' },
      value: { order_id: '#ORD-123', order_status: 'processing' },
    };
    const facts = factsFor([customOp], [claim('Order #ORD-123 has been shipped.', 9)]);
    const out = findOutcomeStatusContradictions(facts, customMapping);
    expect(out).toHaveLength(1);
    expect(out[0]!.entityId).toBe('ord-123');
    expect(out[0]!.actualStatus).toBe('processing');
    expect(out[0]!.assertedStatus).toBe('shipped');
  });

  it('renamed mapper mismatch: wrong tool name never matches', () => {
    const wrongMapping: readonly OutcomeFieldMapping[] = [
      {
        readerToolNames: ['get_invoice_details'],
        entityArg: 'invoice_id',
        statusField: 'status',
        terminalWords: ['paid'],
      },
    ];
    const facts = factsFor(
      [readOp('c1', '#W4967593', 'processed', 5)],
      [claim('Delivered order #W4967593.', 9)],
    );
    const out = findOutcomeStatusContradictions(facts, wrongMapping);
    expect(out).toHaveLength(0);
  });
});
