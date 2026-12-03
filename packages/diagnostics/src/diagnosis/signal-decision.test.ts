import { describe, expect, it } from 'vitest';
import { diagnosticSignalFixture } from '../__fixtures__/diagnostic-signal.js';
import type { EvaluatedSignal } from '../signals/types.js';
import { confirmed, isConfirmed, isLead, lead, rejected, withheld } from './signal-decision.js';

function assessment(decision: EvaluatedSignal['decision']): EvaluatedSignal {
  return {
    signal: diagnosticSignalFixture(),
    decision,
    observationRole: 'independent',
    rootSignalId: null,
    pendingReview: false,
  };
}

describe('signal decisions', () => {
  it('recognizes confirmed assessments', () => {
    expect(isConfirmed(assessment(confirmed('deterministic')))).toBe(true);
    expect(isConfirmed(assessment(confirmed('review')))).toBe(true);
    expect(isConfirmed(assessment(lead('review_unavailable')))).toBe(false);
  });

  it('recognizes leads', () => {
    expect(isLead(assessment(lead('review_budget_exhausted')))).toBe(true);
    expect(isLead(assessment(confirmed('review')))).toBe(false);
  });

  it('builds the four authoritative states with stable reason codes', () => {
    expect(confirmed('review')).toEqual({ status: 'confirmed', source: 'review' });
    expect(lead('unclosed_lexical_signal')).toEqual({
      status: 'lead',
      reason: 'unclosed_lexical_signal',
    });
    expect(rejected('model_review_dismissed')).toEqual({
      status: 'rejected',
      reason: 'model_review_dismissed',
    });
    expect(withheld('proof_not_closed')).toEqual({
      status: 'withheld',
      reason: 'proof_not_closed',
    });
  });

  it('attaches a handoff to a lead/rejection when provided', () => {
    const handoff = {
      aggregationKey: 'k',
      evidenceChain: [],
      anchor: null,
      tool: null,
    };
    expect(lead('review_inconclusive', handoff)).toEqual({
      status: 'lead',
      reason: 'review_inconclusive',
      handoff,
    });
    expect(rejected('model_review_duplicate', handoff)).toEqual({
      status: 'rejected',
      reason: 'model_review_duplicate',
      handoff,
    });
  });
});
