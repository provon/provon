import { describe, expect, it } from 'vitest';
import { checkCapabilities } from './check-capabilities.js';

describe('eval check-capabilities projection', () => {
  it('rule-signals emits flat signals with no review, causal adjudication, or root selection', () => {
    const capability = checkCapabilities('rule-signals');
    expect(capability.profile).toBe('rule-signals');
    expect(capability.outputKind).toBe('signals');
    expect(capability.semanticReview).toBe(false);
    // rule-signals emits flat signals: no causal graph / observation-role
    // adjudication and no root-cause selection.
    expect(capability.causalAdjudication).toBe(false);
    expect(capability.rootCauseSelection).toBe(false);
    expect(capability.emitsStatuses).not.toContain('rejected');
  });

  it('reviewed-check emits a check with all three stages', () => {
    const capability = checkCapabilities('reviewed-check');
    expect(capability.profile).toBe('reviewed-check');
    expect(capability.outputKind).toBe('check');
    expect(capability.semanticReview).toBe(true);
    expect(capability.causalAdjudication).toBe(true);
    expect(capability.rootCauseSelection).toBe(true);
    expect(capability.emitsStatuses).toEqual(['confirmed', 'lead', 'rejected', 'withheld']);
  });
});
