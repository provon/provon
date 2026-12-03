import type { DiagnosticSignal } from '../signals/types.js';

export function diagnosticSignalFixture(
  overrides: Partial<DiagnosticSignal> = {},
): DiagnosticSignal {
  const id = overrides.id ?? 'signal-test';
  return {
    id,
    categoryKey: 'runtime-interruption',
    stage: 'execution',
    attribution: 'agent',
    reviewFamily: 'operation_state',
    evidenceKind: 'mechanical_predicate',
    observedParticipant: null,
    title: 'Test signal',
    summary: 'Test signal summary',
    severity: 'medium',
    score: 0.8,
    confidence: 0.8,
    signalSignature: id,
    evidenceRefs: [],
    causality: { kind: 'independent', causedBy: [] },
    anchor: null,
    rootCauseLocation: null,
    diagnosticRationale: null,
    remediationHint: null,
    relatedEventIds: [],
    metadata: {},
    ...overrides,
  };
}
