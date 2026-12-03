import { describe, expect, it } from 'vitest';
import { diagnosticSignalFixture } from '../../__fixtures__/diagnostic-signal.js';
import {
  diagnosticEventFixture,
  diagnosticEvidenceRefFixture,
  diagnosticTrajectoryFixture,
} from '../../__fixtures__/diagnostic-trajectory.js';
import type { EvaluatedSignal } from '../../signals/types.js';
import { emptyReviewAudit } from '../review-audit.js';
import { projectFindingCandidates } from './projection.js';

describe('finding candidate projection', () => {
  it('projects only published signals and preserves root-to-symptom relations', () => {
    const trajectory = diagnosticTrajectoryFixture([
      diagnosticEventFixture({ eventId: 'root-event', kind: 'error', content: 'runtime failed' }),
      diagnosticEventFixture({
        eventId: 'symptom-event',
        kind: 'assistant_message',
        content: 'incomplete answer',
        sequence: 1,
      }),
    ]);
    const rootSignal = diagnosticSignalFixture({
      id: 'root',
      signalSignature: 'root-signature',
      evidenceRefs: trajectory.events[0]!.evidenceRefs,
      metadata: { displayRank: 0 },
    });
    const symptomSignal = diagnosticSignalFixture({
      id: 'symptom',
      signalSignature: 'symptom-signature',
      evidenceRefs: trajectory.events[1]!.evidenceRefs,
      metadata: {},
    });
    const withheldSignal = diagnosticSignalFixture({ id: 'withheld' });
    const assessments: EvaluatedSignal[] = [
      {
        signal: rootSignal,
        decision: { status: 'confirmed', source: 'deterministic' },
        observationRole: 'root',
        rootSignalId: null,
      },
      {
        signal: symptomSignal,
        decision: { status: 'confirmed', source: 'review' },
        observationRole: 'symptom',
        rootSignalId: 'root',
      },
      {
        signal: withheldSignal,
        decision: { status: 'withheld', reason: 'score_below_min' },
        observationRole: 'independent',
        rootSignalId: null,
      },
    ];

    const result = projectFindingCandidates({
      assessments,
      trajectory,
      window: { startMs: 0, endMs: 10 },
      emitCausalRelations: true,
      diagnosis: {
        policyVersion: 'test-policy',
        diagnosisInputHash: 'input-hash',
        outcome: 'failed',
        confidence: 0.8,
        reviewerRefs: [],
        usedModelReview: true,
        usedCachedReview: false,
        reviewError: null,
        reviewAudit: emptyReviewAudit(),
        reviewMetadata: {},
        coverage: trajectory.coverage,
        diagnosticTrajectoryVersion: trajectory.version,
      },
    });

    expect(result.findings).toHaveLength(2);
    expect(result.findings.map((finding) => finding.status)).toEqual(['confirmed', 'confirmed']);
    expect(result.findings[0]?.displayRank).toBe(0);
    expect(result.findings.map((finding) => finding.admissionSource)).toEqual([
      'deterministic',
      'model',
    ]);
    expect(result.causalRelations).toHaveLength(1);
    expect(result.causalRelations[0]?.rootObservationFingerprint).toBe(
      result.findings[0]?.observationFingerprint,
    );
    expect(result.causalRelations[0]?.symptomObservationFingerprint).toBe(
      result.findings[1]?.observationFingerprint,
    );
  });

  it('orders confirmed findings by displayRank and pins leads to the tail', () => {
    const trajectory = diagnosticTrajectoryFixture([
      diagnosticEventFixture({ eventId: 'event-0', content: 'a' }),
      diagnosticEventFixture({ eventId: 'event-1', content: 'b', sequence: 1 }),
      diagnosticEventFixture({ eventId: 'event-2', content: 'c', sequence: 2 }),
      diagnosticEventFixture({ eventId: 'event-3', content: 'd', sequence: 3 }),
    ]);
    const makeSignal = (id: string, displayRank: number | undefined, eventIdx: number) =>
      diagnosticSignalFixture({
        id,
        title: id,
        signalSignature: `${id}-sig`,
        evidenceRefs: [trajectory.events[eventIdx]!.evidenceRefs[0]!],
        metadata: displayRank === undefined ? {} : { displayRank },
      });
    const assessments: EvaluatedSignal[] = [
      {
        signal: makeSignal('mid', 2, 0),
        decision: { status: 'confirmed', source: 'deterministic' },
        observationRole: 'independent',
        rootSignalId: null,
      },
      {
        signal: makeSignal('top', 0, 1),
        decision: { status: 'confirmed', source: 'deterministic' },
        observationRole: 'independent',
        rootSignalId: null,
      },
      {
        signal: makeSignal('tie-a', 0, 2),
        decision: { status: 'confirmed', source: 'deterministic' },
        observationRole: 'independent',
        rootSignalId: null,
      },
      {
        signal: makeSignal('lead-1', undefined, 3),
        decision: { status: 'lead', reason: 'unclosed_lexical_signal' },
        observationRole: 'independent',
        rootSignalId: null,
      },
    ];

    const result = projectFindingCandidates({
      assessments,
      trajectory,
      window: { startMs: 0, endMs: 10 },
      emitCausalRelations: false,
      diagnosis: diagnosisFixture(trajectory),
    });

    expect(result.findings.map((finding) => finding.title)).toEqual([
      'top',
      'tie-a',
      'mid',
      'lead-1',
    ]);
    expect(result.findings.map((finding) => finding.status)).toEqual([
      'confirmed',
      'confirmed',
      'confirmed',
      'lead',
    ]);
    // Ties keep assessment order (stable), leads stay after every confirmed finding.
    expect(result.findings[3]?.displayRank).toBe(-1);
  });

  it('gives step-only evidence a per-step identity instead of a conversation alias', () => {
    const trajectory = diagnosticTrajectoryFixture([
      diagnosticEventFixture({ eventId: 'anchor-event', content: 'x' }),
    ]);
    const signal = diagnosticSignalFixture({
      id: 'step-signal',
      signalSignature: 'step-sig',
      evidenceRefs: [
        diagnosticEvidenceRefFixture({ eventId: null, spanId: null, stepIndex: 5 }),
        diagnosticEvidenceRefFixture({ eventId: null, spanId: null, stepIndex: 9 }),
        diagnosticEvidenceRefFixture({ eventId: null, spanId: null, stepIndex: null }),
      ],
    });
    const assessments: EvaluatedSignal[] = [
      {
        signal,
        decision: { status: 'confirmed', source: 'deterministic' },
        observationRole: 'independent',
        rootSignalId: null,
      },
    ];

    const result = projectFindingCandidates({
      assessments,
      trajectory,
      window: { startMs: 0, endMs: 10 },
      emitCausalRelations: false,
      diagnosis: diagnosisFixture(trajectory),
    });

    expect(result.findings[0]?.evidence.map((entry) => entry.ref)).toEqual([
      'step:conv-1:5',
      'step:conv-1:9',
      'conversation:conv-1',
    ]);
  });
});

function diagnosisFixture(trajectory: ReturnType<typeof diagnosticTrajectoryFixture>) {
  return {
    policyVersion: 'test-policy',
    diagnosisInputHash: 'input-hash',
    outcome: 'failed' as const,
    confidence: 0.8,
    reviewerRefs: [],
    usedModelReview: true,
    usedCachedReview: false,
    reviewError: null,
    reviewAudit: emptyReviewAudit(),
    reviewMetadata: {},
    coverage: trajectory.coverage,
    diagnosticTrajectoryVersion: trajectory.version,
  };
}
