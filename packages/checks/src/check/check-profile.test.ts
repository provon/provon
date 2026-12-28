import { describe, expect, it } from 'vitest';
import { reviewerRunsForProfile, isCheckProfile } from './check-profile.js';

describe('check profile', () => {
  it('gates structured review only for reviewed-check', () => {
    // The production core consults ONLY this boolean gate. The richer capability
    // record (outputKind / causalAdjudication / rootCauseSelection / emitsStatuses)
    // is an eval/run-metadata projection, tested alongside scripts/evaluations and
    // the CLI public output.
    expect(reviewerRunsForProfile('rule-signals')).toBe(false);
    expect(reviewerRunsForProfile('reviewed-check')).toBe(true);
  });

  it('guards check profile strings', () => {
    expect(isCheckProfile('rule-signals')).toBe(true);
    expect(isCheckProfile('reviewed-check')).toBe(true);
    expect(isCheckProfile('not-a-profile')).toBe(false);
  });
});
