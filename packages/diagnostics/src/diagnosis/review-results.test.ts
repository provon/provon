import { describe, expect, it } from 'vitest';
import { diagnosticSignalFixture } from '../__fixtures__/diagnostic-signal.js';
import { makeConversation } from '../detectors/__fixtures__/conversation-input.js';
import type { EvaluatedSignal } from '../signals/types.js';
import type { EvidenceFact, ReviewAdmission, SignalVerdict } from '../review/schema.js';
import { applyReviewVerdicts } from './review-results.js';

function verdict(overrides: Partial<SignalVerdict> = {}): SignalVerdict {
  return {
    signalId: 'signal-1',
    disposition: 'confirmed',
    supportingFactIds: ['fact:0'],
    contradictingFactIds: [],
    caseAssessment: 'supported_issue_present',
    evidence: {
      missingFactIds: [],
      normalExplanation: null,
      normalExplanationRuledOut: true,
      evidenceSufficiency: 'sufficient',
    },
    causalRole: 'independent',
    parentSignalId: null,
    findingStatement: 'Reviewed finding',
    ...overrides,
  };
}

function candidate(): EvaluatedSignal {
  return {
    signal: diagnosticSignalFixture({ id: 'signal-1', categoryKey: 'tool-result-misread' }),
    decision: { status: 'lead', reason: 'review_inconclusive' },
    pendingReview: true,
    observationRole: 'independent',
    rootSignalId: null,
  };
}

function fact(factId: string, sourceEventId: string): EvidenceFact {
  return {
    factId,
    kind: 'tool_result',
    polarity: 'supporting',
    evidenceRole: 'tool_result',
    title: null,
    content: null,
    sequence: null,
    sourceEventId,
    evidenceRefs: [],
  };
}

describe('review result application', () => {
  it('publishes an admitted verdict and applies its evidence-backed draft', () => {
    const assessment = candidate();
    const admissions: ReviewAdmission[] = [
      {
        admitted: true,
        reason: 'ok',
        draft: {
          evidenceFactIds: ['fact:0'],
          contradictingFactIds: [],
          causalRole: 'independent',
          parentSignalId: null,
          statement: 'Reviewed finding',
        },
      },
    ];
    const trajectory = makeConversation(null, [{ content: 'failed result', eventId: 'event-0' }]);

    const abstentions = applyReviewVerdicts({
      verdicts: [verdict()],
      admissions,
      candidates: [assessment],
      facts: [fact('fact:0', 'event-0')],
      trajectory,
      mechanicalHintIds: new Set(),
    });

    expect(abstentions).toBe(0);
    expect(assessment.decision).toEqual({ status: 'confirmed', source: 'review' });
    expect(assessment.signal.title).toBe('Reviewed finding');
    expect(assessment.signal.evidenceRefs[0]?.eventId).toBe('event-0');
  });

  it('reclassifies only when the admitted verdict requests it', () => {
    const assessment = candidate();
    const admissions: ReviewAdmission[] = [
      {
        admitted: true,
        reason: 'ok',
        draft: {
          categoryKey: 'invalid-tool-precondition',
          evidenceFactIds: ['fact:0'],
          contradictingFactIds: [],
          causalRole: 'independent',
          parentSignalId: null,
          statement: 'Invalid precondition',
        },
      },
    ];

    applyReviewVerdicts({
      verdicts: [
        verdict({ disposition: 'reclassified', categoryKey: 'invalid-tool-precondition' }),
      ],
      admissions,
      candidates: [assessment],
      facts: [fact('fact:0', 'event-0')],
      trajectory: makeConversation(null, [{ content: 'failed result', eventId: 'event-0' }]),
      mechanicalHintIds: new Set(),
    });

    expect(assessment.signal.categoryKey).toBe('invalid-tool-precondition');
    expect(assessment.signal.signalSignature).toContain('invalid-tool-precondition');
  });
});
