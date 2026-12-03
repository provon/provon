import { describe, expect, it } from 'vitest';
import { admitReviewVerdicts } from './admission.js';
import { parseReviewResponse } from './review-response.js';
import { makeReviewBundle } from '../__fixtures__/review-bundle.js';

describe('parseReviewResponse', () => {
  it('parses a flat confirmed verdict and synthesizes inconclusive for unaddressed signals', () => {
    const out = parseReviewResponse(
      JSON.stringify({
        verdicts: [
          {
            signalId: 'sig-1',
            disposition: 'confirmed',
            supportingFactIds: ['fact:1'],
            contradictingFactIds: [],
            causalRole: 'root_cause',
            parentSignalId: null,
            findingStatement: 'x',
          },
        ],
      }),
      makeReviewBundle(),
    );
    expect(out.verdicts.find((v) => v.signalId === 'sig-1')!.disposition).toBe('confirmed');
    expect(out.verdicts.find((v) => v.signalId === 'sig-2')!.disposition).toBe('inconclusive');
  });

  it('parses task criteria assessments and criterion-linked findings', () => {
    const bundle = makeReviewBundle();
    bundle.taskCriteria = {
      goal: 'Return the correct price.',
      explicitConstraints: [],
      requiredOutcomes: [
        {
          id: 'criterion:goal',
          statement: 'Return the correct price.',
          sourceFactIds: ['fact:1'],
          source: 'user',
        },
      ],
      requiredActions: [],
      completionMode: 'final-message',
      runEnded: true,
      coverageComplete: true,
    };
    const out = parseReviewResponse(
      JSON.stringify({
        diagnosisAssessment: {
          caseAssessment: 'supported_issue_present',
          criterionAssessments: [
            {
              criterionId: 'criterion:goal',
              status: 'violated',
              supportingFactIds: ['fact:0', 'fact:1'],
              contradictingFactIds: [],
              missingEvidenceRequirements: [],
              strongestNormalExplanation: null,
              normalExplanationRuledOut: true,
            },
          ],
        },
        verdicts: [
          {
            signalId: 'sig-2',
            disposition: 'confirmed',
            criterionIds: ['criterion:goal'],
            proofMode: 'contradiction',
            supportingFactIds: ['fact:0', 'fact:1'],
            contradictingFactIds: [],
            causalRole: 'root_cause',
            parentSignalId: null,
            findingStatement: 'The returned price contradicts the tool result.',
            caseAssessment: 'supported_issue_present',
            missingFactIds: [],
            normalExplanation: null,
            normalExplanationRuledOut: true,
            evidenceSufficiency: 'sufficient',
          },
        ],
      }),
      bundle,
    );
    expect(out.diagnosisAssessment.criterionAssessments[0]).toMatchObject({
      criterionId: 'criterion:goal',
      status: 'violated',
    });
    expect(out.verdicts.find((v) => v.signalId === 'sig-2')).toMatchObject({
      criterionIds: ['criterion:goal'],
      proofMode: 'contradiction',
    });
  });

  it('drops a verdict with an unknown signalId', () => {
    const out = parseReviewResponse(
      JSON.stringify({
        verdicts: [
          {
            signalId: 'sig-999',
            disposition: 'confirmed',
            supportingFactIds: ['fact:1'],
            causalRole: 'independent',
            parentSignalId: null,
          },
        ],
      }),
      makeReviewBundle(),
    );
    expect(out.verdicts.find((v) => v.signalId === 'sig-999')).toBeUndefined();
  });

  it('drops both copies on a duplicate signalId', () => {
    const out = parseReviewResponse(
      JSON.stringify({
        verdicts: [
          {
            signalId: 'sig-1',
            disposition: 'confirmed',
            supportingFactIds: ['fact:1'],
            causalRole: 'independent',
            parentSignalId: null,
          },
          {
            signalId: 'sig-1',
            disposition: 'confirmed',
            supportingFactIds: ['fact:1'],
            causalRole: 'independent',
            parentSignalId: null,
          },
        ],
      }),
      makeReviewBundle(),
    );
    expect(out.verdicts.filter((v) => v.signalId === 'sig-1')).toHaveLength(0);
  });

  it('collapses to all-inconclusive when the payload is unparseable', () => {
    const out = parseReviewResponse('not json', makeReviewBundle());
    expect(out.verdicts.every((v) => v.disposition === 'inconclusive')).toBe(true);
  });

  it('accepts a reclassified verdict carrying a builtin categoryKey', () => {
    const out = parseReviewResponse(
      JSON.stringify({
        verdicts: [
          {
            signalId: 'sig-2',
            disposition: 'reclassified',
            categoryKey: 'tool-result-misread',
            supportingFactIds: ['fact:0', 'fact:1'],
            contradictingFactIds: [],
            causalRole: 'independent',
            parentSignalId: null,
            findingStatement: 'x',
          },
        ],
      }),
      makeReviewBundle(),
    );
    expect(out.verdicts.find((v) => v.signalId === 'sig-2')!.categoryKey).toBe(
      'tool-result-misread',
    );
  });

  it('leaves category authorization to the mechanical admission gate', () => {
    const out = parseReviewResponse(
      JSON.stringify({
        verdicts: [
          {
            signalId: 'sig-2',
            disposition: 'reclassified',
            categoryKey: 'not_a_real_category',
            supportingFactIds: ['fact:0', 'fact:1'],
            contradictingFactIds: [],
            causalRole: 'independent',
            parentSignalId: null,
            findingStatement: 'x',
            caseAssessment: 'supported_issue_present',
            evidence: {
              missingFactIds: [],
              normalExplanation: null,
              normalExplanationRuledOut: true,
              evidenceSufficiency: 'sufficient',
            },
          },
        ],
      }),
      makeReviewBundle(),
    );
    const verdict = out.verdicts.find((value) => value.signalId === 'sig-2')!;
    expect(verdict.categoryKey).toBe('not_a_real_category');
    const [admission] = admitReviewVerdicts(
      [verdict],
      makeReviewBundle(),
      new Map([['sig-2', ['fact:0', 'fact:1']]]),
    );
    expect(admission).toEqual({ admitted: false, reason: 'category_not_allowed' });
  });

  it('enforces the declarative minimumSupportingFacts requirement generically', () => {
    const bundle = makeReviewBundle();
    // Declare a category that needs at least two supporting facts.
    bundle.signals[0]!.reviewPolicy.evidenceRequirements = {
      requiresRoles: [],
      minimumSupportingFacts: 2,
      confusableWith: ['a short-but-complete narration'],
      rejectIf: [],
    };
    const verdict = {
      signalId: 'sig-1',
      disposition: 'confirmed' as const,
      supportingFactIds: ['fact:1'],
      contradictingFactIds: [],
      causalRole: 'root_cause' as const,
      parentSignalId: null,
      findingStatement: 'x',
      caseAssessment: 'supported_issue_present' as const,
      evidence: {
        missingFactIds: [],
        normalExplanation: null,
        normalExplanationRuledOut: true,
        evidenceSufficiency: 'sufficient' as const,
      },
    };
    const [admission] = admitReviewVerdicts(
      [verdict],
      bundle,
      new Map([['sig-1', ['fact:0', 'fact:1']]]),
    );
    // Only one supporting fact cited against a requirement of two.
    expect(admission).toEqual({ admitted: false, reason: 'missing_evidence' });
  });

  it('rejects when a declarative rejectIf predicate fires (self-overlapping citation)', () => {
    const bundle = makeReviewBundle();
    bundle.signals[0]!.reviewPolicy.evidenceRequirements = {
      requiresRoles: [],
      minimumSupportingFacts: 1,
      confusableWith: [],
      rejectIf: [{ kind: 'overlapping_support_and_counter' }],
    };
    const verdict = {
      signalId: 'sig-1',
      disposition: 'confirmed' as const,
      supportingFactIds: ['fact:1'],
      // Same fact cited as both supporting and contradicting -> self-inconsistent.
      contradictingFactIds: ['fact:1'],
      causalRole: 'root_cause' as const,
      parentSignalId: null,
      findingStatement: 'x',
      caseAssessment: 'supported_issue_present' as const,
      evidence: {
        missingFactIds: [],
        normalExplanation: null,
        normalExplanationRuledOut: true,
        evidenceSufficiency: 'sufficient' as const,
      },
    };
    const [admission] = admitReviewVerdicts(
      [verdict],
      bundle,
      new Map([['sig-1', ['fact:0', 'fact:1']]]),
    );
    expect(admission).toEqual({ admitted: false, reason: 'reject_condition_hit' });
  });

  it('accepts when the same rejectIf predicate does not fire', () => {
    const bundle = makeReviewBundle();
    bundle.signals[0]!.reviewPolicy.evidenceRequirements = {
      requiresRoles: [],
      minimumSupportingFacts: 1,
      confusableWith: [],
      rejectIf: [{ kind: 'overlapping_support_and_counter' }],
    };
    const verdict = {
      signalId: 'sig-1',
      disposition: 'confirmed' as const,
      supportingFactIds: ['fact:1'],
      contradictingFactIds: [],
      causalRole: 'root_cause' as const,
      parentSignalId: null,
      findingStatement: 'x',
      caseAssessment: 'supported_issue_present' as const,
      evidence: {
        missingFactIds: [],
        normalExplanation: null,
        normalExplanationRuledOut: true,
        evidenceSufficiency: 'sufficient' as const,
      },
    };
    const [admission] = admitReviewVerdicts(
      [verdict],
      bundle,
      new Map([['sig-1', ['fact:0', 'fact:1']]]),
    );
    expect(admission.admitted).toBe(true);
  });

  it('rejects when a cited supporting fact is closure counter-evidence', () => {
    const bundle = makeReviewBundle();
    bundle.signalEvidenceLinks = [
      { signalId: 'sig-1', factId: 'fact:1', evidenceRole: 'claim', polarity: 'contradicting' },
    ];
    bundle.signals[0]!.reviewPolicy.evidenceRequirements = {
      requiresRoles: [],
      minimumSupportingFacts: 1,
      confusableWith: [],
      rejectIf: [{ kind: 'support_fact_is_counter_evidence' }],
    };
    const verdict = {
      signalId: 'sig-1',
      disposition: 'confirmed' as const,
      supportingFactIds: ['fact:1'],
      contradictingFactIds: [],
      causalRole: 'root_cause' as const,
      parentSignalId: null,
      findingStatement: 'x',
      caseAssessment: 'supported_issue_present' as const,
      evidence: {
        missingFactIds: [],
        normalExplanation: null,
        normalExplanationRuledOut: true,
        evidenceSufficiency: 'sufficient' as const,
      },
    };
    const [admission] = admitReviewVerdicts(
      [verdict],
      bundle,
      new Map([['sig-1', ['fact:0', 'fact:1']]]),
    );
    expect(admission).toEqual({ admitted: false, reason: 'reject_condition_hit' });
  });

  it('keeps TaskCriteria additive and does not require criterion fields on rule verdicts', () => {
    const bundle = makeReviewBundle();
    bundle.taskCriteria = {
      goal: 'Return the correct price.',
      explicitConstraints: [],
      requiredOutcomes: [
        {
          id: 'criterion:goal',
          statement: 'Return the correct price.',
          sourceFactIds: ['fact:0'],
          source: 'user',
        },
      ],
      requiredActions: [],
      completionMode: 'unknown',
      runEnded: false,
      coverageComplete: false,
    };
    const verdict = {
      signalId: 'sig-1',
      disposition: 'confirmed' as const,
      supportingFactIds: ['fact:1'],
      contradictingFactIds: [],
      causalRole: 'root_cause' as const,
      parentSignalId: null,
      findingStatement: 'The final answer states a value without support.',
      caseAssessment: 'supported_issue_present' as const,
      evidence: {
        missingFactIds: [],
        normalExplanation: null,
        normalExplanationRuledOut: true,
        evidenceSufficiency: 'sufficient' as const,
      },
    };

    const [admission] = admitReviewVerdicts([verdict], bundle, new Map([['sig-1', ['fact:1']]]));

    expect(admission.admitted).toBe(true);
  });

  it('does not let criterion-linked facts expand a rule verdict evidence closure', () => {
    const bundle = makeReviewBundle();
    bundle.taskCriteria = {
      goal: 'Return the correct price.',
      explicitConstraints: [],
      requiredOutcomes: [
        {
          id: 'criterion:goal',
          statement: 'Return the correct price.',
          sourceFactIds: ['fact:0'],
          source: 'user',
        },
      ],
      requiredActions: [],
      completionMode: 'final-message',
      runEnded: true,
      coverageComplete: true,
    };
    const verdict = {
      signalId: 'sig-1',
      disposition: 'confirmed' as const,
      criterionIds: ['criterion:goal'],
      proofMode: 'contradiction' as const,
      supportingFactIds: ['fact:0'],
      contradictingFactIds: [],
      causalRole: 'root_cause' as const,
      parentSignalId: null,
      findingStatement: 'The tool result contradicts the final answer.',
      caseAssessment: 'supported_issue_present' as const,
      evidence: {
        missingFactIds: [],
        normalExplanation: null,
        normalExplanationRuledOut: true,
        evidenceSufficiency: 'sufficient' as const,
      },
    };

    const [admission] = admitReviewVerdicts([verdict], bundle, new Map([['sig-1', ['fact:1']]]));

    expect(admission).toEqual({ admitted: false, reason: 'fact_out_of_scope' });
  });
});
