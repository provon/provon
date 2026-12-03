import { describe, expect, it } from 'vitest';
import type { ReviewSignalView, SignalVerdict } from './schema.js';
import { providerInterruptionSafetyGate } from './admission.js';

/**
 * Unit-test the named provider-interruption safety-gate classifier in isolation.
 * These gates are retained as mechanical safety vetoes (see admission.ts note);
 * this test pins each of the three conditions so a future change that relaxes or
 * re-surfaces them cannot silently shift root-cause attribution.
 */
function interruptionSignal(facts: Record<string, unknown>): ReviewSignalView {
  return {
    signalId: 'sig-pi',
    categoryKey: 'runtime-interruption',
    reviewFamily: 'provider_interruption',
    reviewPolicy: { family: 'provider_interruption', categoryOptions: [] },
    directFactRefs: [],
    facts,
    deterministicVerdict: 'inconclusive',
    deterministicReason: null,
  } as unknown as ReviewSignalView;
}

function verdict(causalRole: SignalVerdict['causalRole']): SignalVerdict {
  return {
    signalId: 'sig-pi',
    disposition: 'confirmed',
    supportingFactIds: ['fact:0'],
    contradictingFactIds: [],
    causalRole,
    parentSignalId: null,
    findingStatement: 'The cited facts establish the observed diagnostic issue.',
    caseAssessment: 'supported_issue_present',
    evidence: {
      missingFactIds: [],
      normalExplanationRuledOut: true,
      evidenceSufficiency: 'sufficient',
    },
  } as unknown as SignalVerdict;
}

describe('providerInterruptionSafetyGate (retained mechanical safety veto)', () => {
  it('flags a terminal interruption reached after a prior failure (independent root)', () => {
    const signal = interruptionSignal({
      terminalOnly: true,
      occurredAfterFailure: true,
      requiredForGoal: false,
      earlierWebChallengePresent: false,
      interruptionEvidenceKind: 'narrative',
      priorFailureSameOperation: true,
    });
    expect(providerInterruptionSafetyGate(signal, verdict('independent'), true)).toBe(
      'terminal_interruption_after_failure',
    );
  });

  it('flags a runtime traceback landing on a late brand-new search', () => {
    const signal = interruptionSignal({
      interruptionEvidenceKind: 'runtime_traceback',
      earlierWebChallengePresent: false,
      interruptedOperationIsNewSearch: true,
      blockedOperationPriorTurnCount: 3,
      requiredForGoal: false,
    });
    expect(providerInterruptionSafetyGate(signal, verdict('root_cause'), true)).toBe(
      'runtime_traceback_on_late_new_search',
    );
  });

  it('flags a terminal traceback sitting under an earlier web challenge', () => {
    const signal = interruptionSignal({
      interruptionEvidenceKind: 'runtime_traceback',
      earlierWebChallengePresent: true,
    });
    expect(providerInterruptionSafetyGate(signal, verdict('root_cause'), true)).toBe(
      'terminal_traceback_with_earlier_challenge',
    );
  });

  it('returns null for non-provider-interruption families', () => {
    const signal = interruptionSignal({ terminalOnly: true, occurredAfterFailure: true });
    signal.reviewFamily = 'tool_result_misread';
    expect(providerInterruptionSafetyGate(signal, verdict('independent'), true)).toBeNull();
  });

  it('returns null when the interruption was required for the goal (first-principles exception)', () => {
    const signal = interruptionSignal({
      terminalOnly: true,
      occurredAfterFailure: true,
      requiredForGoal: true,
      earlierWebChallengePresent: false,
      interruptionEvidenceKind: 'narrative',
      priorFailureSameOperation: false,
    });
    expect(providerInterruptionSafetyGate(signal, verdict('independent'), true)).toBeNull();
  });
});
