import { describe, expect, it } from 'vitest';
import { reviewerRunsForProfile, isDiagnosisProfile } from './diagnosis-profile.js';

describe('diagnosis profile', () => {
  it('gates structured review only for reviewed-diagnosis', () => {
    // The production core consults ONLY this boolean gate. The richer capability
    // record (outputKind / causalAdjudication / rootCauseSelection / emitsStatuses)
    // is an eval/run-metadata projection, tested alongside scripts/evaluations and
    // the CLI public output.
    expect(reviewerRunsForProfile('rule-signals')).toBe(false);
    expect(reviewerRunsForProfile('reviewed-diagnosis')).toBe(true);
  });

  it('guards diagnosis profile strings', () => {
    expect(isDiagnosisProfile('rule-signals')).toBe(true);
    expect(isDiagnosisProfile('reviewed-diagnosis')).toBe(true);
    expect(isDiagnosisProfile('not-a-profile')).toBe(false);
  });
});
