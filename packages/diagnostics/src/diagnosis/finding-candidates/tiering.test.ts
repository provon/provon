import { describe, expect, it } from 'vitest';
import { diagnosticSignalFixture } from '../../__fixtures__/diagnostic-signal.js';
import type { EvaluatedSignal } from '../../signals/types.js';
import { assignCausalObservationRoles } from '../causal/root-cause-adjudication.js';
import type { CausalInferenceOptions } from '../causal/signal-graph.js';
import { assignFindingCandidateTiers } from './tiering.js';

const EXPLICIT_ONLY: CausalInferenceOptions = { autoInfer: false, maxInferredDistance: 0 };

function published(
  id: string,
  overrides: Partial<EvaluatedSignal['signal']> = {},
): EvaluatedSignal {
  return {
    signal: diagnosticSignalFixture({ id, signalSignature: id, ...overrides }),
    decision: { status: 'confirmed', source: 'deterministic' },
    observationRole: 'independent',
    rootSignalId: null,
    pendingReview: false,
  };
}

describe('finding candidate display ranking', () => {
  it('ranks the top findings ascending while keeping overflow confirmed', () => {
    const rootA = published('root-a', { score: 0.9 });
    const rootB = published('root-b', { score: 0.8 });
    const rootC = published('root-c', { score: 0.7 });
    const symptomA = published('sym-a', {
      score: 0.6,
      causality: { kind: 'consequence', causedBy: ['root-a'] },
    });
    const assessments = [rootA, rootB, rootC, symptomA];
    assignCausalObservationRoles(assessments, EXPLICIT_ONLY);
    assignFindingCandidateTiers(assessments, 2);

    // The cap of 2 promotes the two highest; the rest overflow with a higher rank.
    expect(rootA.signal.metadata.displayRank).toBe(0);
    expect(rootB.signal.metadata.displayRank).toBe(1);
    expect(rootC.signal.metadata.displayRank as number).toBeGreaterThanOrEqual(2);
    expect(rootC.decision.status).toBe('confirmed');
    expect(symptomA.decision.status).toBe('confirmed');
  });

  it('lets a symptom inherit its root display rank', () => {
    const lowRoot = published('root-low', { score: 0.3 });
    const highRoot = published('root-high', { score: 0.95 });
    const symptom = published('sym-low', {
      causality: { kind: 'consequence', causedBy: ['root-low'] },
    });
    const assessments = [lowRoot, highRoot, symptom];
    assignCausalObservationRoles(assessments, EXPLICIT_ONLY);
    assignFindingCandidateTiers(assessments, 1);

    expect(highRoot.signal.metadata.displayRank).toBe(0);
    expect(symptom.signal.metadata.displayRank).toBe(lowRoot.signal.metadata.displayRank);
    expect(symptom.decision.status).toBe('confirmed');
  });

  it('reserves rank 0 for a review-declared root cause', () => {
    const reviewedRoot = published('reviewed-root', {
      score: 0.3,
      categoryKey: 'runtime-interruption',
    });
    reviewedRoot.decision = { status: 'confirmed', source: 'review' };
    reviewedRoot.signal.metadata = { review: { causalRole: 'root_cause' } };
    const highOther = published('root-high', {
      score: 0.99,
      categoryKey: 'plan-step-omitted',
    });
    const assessments = [reviewedRoot, highOther];
    assignFindingCandidateTiers(assessments, 1, reviewedRoot.signal.id);

    expect(reviewedRoot.signal.metadata.displayRank).toBe(0);
    expect(highOther.signal.metadata.displayRank as number).toBeGreaterThan(0);
  });
});
