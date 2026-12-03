import { describe, expect, it } from 'vitest';
import type { CausalInferenceOptions } from './signal-graph.js';
import { diagnosticSignalFixture } from '../../__fixtures__/diagnostic-signal.js';
import type { EvaluatedSignal } from '../../signals/types.js';
import { assignCausalObservationRoles, selectRootCause } from './root-cause-adjudication.js';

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
  };
}

describe('root-cause adjudication', () => {
  it('assigns root and symptom roles without changing publication decisions', () => {
    const root = published('root', {
      categoryKey: 'runtime-interruption',
      evidenceRefs: [
        { eventId: 'root-event', traceId: null, spanId: null, stepIndex: 1, source: 'span' },
      ],
    });
    const symptom = published('symptom', {
      categoryKey: 'plan-step-omitted',
      causality: { kind: 'consequence', causedBy: ['root'] },
      evidenceRefs: [
        { eventId: 'symptom-event', traceId: null, spanId: null, stepIndex: 2, source: 'span' },
      ],
    });

    assignCausalObservationRoles([root, symptom], EXPLICIT_ONLY);

    expect(root).toMatchObject({ observationRole: 'root', rootSignalId: null });
    expect(symptom).toMatchObject({ observationRole: 'symptom', rootSignalId: 'root' });
    expect(root.signal.evidenceRefs.map((ref) => ref.eventId)).toEqual(
      expect.arrayContaining(['root-event', 'symptom-event']),
    );
  });

  it('keeps an isolated signal independent', () => {
    const only = published('only');
    assignCausalObservationRoles([only], EXPLICIT_ONLY);
    expect(only.observationRole).toBe('independent');
  });

  it('does not infer a final root from deterministic causal structure', () => {
    const root = published('root', { categoryKey: 'runtime-interruption' });
    const symptom = published('symptom', {
      causality: { kind: 'consequence', causedBy: ['root'] },
    });
    const assessments = [root, symptom];
    assignCausalObservationRoles(assessments, EXPLICIT_ONLY);

    expect(root.observationRole).toBe('root');
    expect(selectRootCause(assessments)).toBeNull();
  });

  it('selects the unique root explicitly declared by review', () => {
    const root = published('root', { categoryKey: 'runtime-interruption' });
    root.decision = { status: 'confirmed', source: 'review' };
    root.signal.metadata = { review: { causalRole: 'root_cause' } };

    expect(selectRootCause([root])?.signal.id).toBe('root');
  });

  it('fails closed when review declares multiple roots', () => {
    const first = published('first');
    first.decision = { status: 'confirmed', source: 'review' };
    first.signal.metadata = { review: { causalRole: 'root_cause' } };
    const second = published('second');
    second.decision = { status: 'confirmed', source: 'review' };
    second.signal.metadata = { review: { causalRole: 'root_cause' } };

    expect(selectRootCause([first, second])).toBeNull();
  });

  it('does not infer a final root from review-admitted independent findings', () => {
    const independent = published('independent', { categoryKey: 'runtime-interruption' });
    independent.decision = { status: 'confirmed', source: 'review' };
    independent.signal.metadata = { review: { causalRole: 'independent' } };

    expect(selectRootCause([independent])).toBeNull();
  });
});
