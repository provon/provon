import { describe, expect, it } from 'vitest';
import { diagnosisCapabilities } from './diagnosis-capabilities.js';

describe('eval diagnosis-capabilities projection', () => {
  it('rule-signals emits flat signals with no review, causal adjudication, or root selection', () => {
    const capability = diagnosisCapabilities('rule-signals');
    expect(capability.profile).toBe('rule-signals');
    expect(capability.outputKind).toBe('signals');
    expect(capability.semanticReview).toBe(false);
    // rule-signals emits flat signals: no causal graph / observation-role
    // adjudication and no root-cause selection.
    expect(capability.causalAdjudication).toBe(false);
    expect(capability.rootCauseSelection).toBe(false);
    expect(capability.emitsStatuses).not.toContain('rejected');
  });

  it('reviewed-diagnosis emits a diagnosis with all three stages', () => {
    const capability = diagnosisCapabilities('reviewed-diagnosis');
    expect(capability.profile).toBe('reviewed-diagnosis');
    expect(capability.outputKind).toBe('diagnosis');
    expect(capability.semanticReview).toBe(true);
    expect(capability.causalAdjudication).toBe(true);
    expect(capability.rootCauseSelection).toBe(true);
    expect(capability.emitsStatuses).toEqual(['confirmed', 'lead', 'rejected', 'withheld']);
  });
});
