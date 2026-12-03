import { describe, expect, it } from 'vitest';
import { diagnosticSignalFixture } from '../../__fixtures__/diagnostic-signal.js';
import { applyLifecycleCausalLinks } from './lifecycle-links.js';

const signal = diagnosticSignalFixture;

describe('applyLifecycleCausalLinks', () => {
  it('wires a declared root to the matching plan-step consequence', () => {
    const root = signal({
      id: 'root-1',
      categoryKey: 'capability-mismatch',
      metadata: { causesLifecycleKeys: ['scope:kind:sig'] },
    });
    const planStep = signal({
      id: 'ps-1',
      categoryKey: 'plan-step-omitted',
      causality: { kind: 'consequence', causedBy: [] },
      metadata: { planStepLifecycleKey: 'scope:kind:sig' },
    });

    applyLifecycleCausalLinks([root, planStep]);

    expect(planStep.causality).toEqual({ kind: 'consequence', causedBy: ['root-1'] });
    expect(root.metadata).not.toHaveProperty('symptomSignalIds');
    expect(planStep.metadata).not.toHaveProperty('symptomOfRootSignalId');
  });

  it('leaves signals without a matching lifecycle key untouched', () => {
    const root = signal({
      id: 'root-1',
      categoryKey: 'capability-mismatch',
      metadata: { causesLifecycleKeys: ['scope:kind:other'] },
    });
    const planStep = signal({
      id: 'ps-1',
      categoryKey: 'plan-step-omitted',
      causality: { kind: 'consequence', causedBy: [] },
      metadata: { planStepLifecycleKey: 'scope:kind:different' },
    });
    const unrelated = signal({ id: 'u-1', categoryKey: 'some_other_category' });

    applyLifecycleCausalLinks([root, planStep, unrelated]);

    expect(planStep.causality.causedBy).toEqual([]);
    expect(unrelated.causality.causedBy).toEqual([]);
  });

  it('is idempotent and de-duplicates repeated edges', () => {
    const root = signal({
      id: 'root-1',
      categoryKey: 'capability-mismatch',
      metadata: { causesLifecycleKeys: ['k1'] },
    });
    const planStep = signal({
      id: 'ps-1',
      categoryKey: 'plan-step-omitted',
      causality: { kind: 'consequence', causedBy: [] },
      metadata: { planStepLifecycleKey: 'k1' },
    });

    applyLifecycleCausalLinks([root, planStep]);
    applyLifecycleCausalLinks([root, planStep]);

    expect(planStep.causality.causedBy).toEqual(['root-1']);
  });

  it('ignores non-plan-step signals even with a matching lifecycle key', () => {
    const root = signal({
      id: 'root-1',
      categoryKey: 'capability-mismatch',
      metadata: { causesLifecycleKeys: ['k1'] },
    });
    const unrelated = signal({
      id: 'other-1',
      categoryKey: 'something_else',
      metadata: { planStepLifecycleKey: 'k1' },
    });

    applyLifecycleCausalLinks([root, unrelated]);
    expect(unrelated.causality.causedBy).toEqual([]);
  });
});
