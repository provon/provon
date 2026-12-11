import { describe, expect, it } from 'vitest';
import { benignQuestionKey, verdictQuestionKey } from './decision-request.js';
import { parseDecisionReviewAnswers } from './decision-response.js';
import { admitReviewVerdicts } from './admission.js';
import { makeReviewBundle } from '../__fixtures__/review-bundle.js';
import type { ReviewBundle } from './schema.js';

function verifiedBundle(): ReviewBundle {
  const bundle = makeReviewBundle();
  bundle.signals = bundle.signals.map((signal) => ({
    ...signal,
    deterministicVerdict: 'verified' as const,
  }));
  return bundle;
}

function answers(entries: Record<string, string>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(entries).map(([key, choice]) => [key, { type: 'choice', choice }]),
  );
}

describe('parseDecisionReviewAnswers', () => {
  it('compiles a confirmed vote into a publishable verdict from the mechanical statement and closure', () => {
    const bundle = verifiedBundle();
    const [verdict] = parseDecisionReviewAnswers(
      answers({
        [verdictQuestionKey(0)]: 'confirmed',
        [benignQuestionKey(0)]: 'none',
      }),
      { ...bundle, signals: [bundle.signals[0]!] },
    );

    expect(verdict).toMatchObject({
      signalId: 'sig-1',
      disposition: 'confirmed',
      findingStatement: 'unsupported-claim mechanical statement',
      supportingFactIds: ['fact:1'],
      caseAssessment: 'supported_issue_present',
      evidence: {
        missingFactIds: [],
        normalExplanation: null,
        normalExplanationRuledOut: true,
        evidenceSufficiency: 'sufficient',
      },
    });
  });

  it('admits a decision-confirmed verdict through the same mechanical gate', () => {
    const bundle = verifiedBundle();
    const verdicts = parseDecisionReviewAnswers(
      answers({
        [verdictQuestionKey(0)]: 'confirmed',
        [benignQuestionKey(0)]: 'none',
        [verdictQuestionKey(1)]: 'confirmed',
        [benignQuestionKey(1)]: 'none',
      }),
      bundle,
    );
    const admissions = admitReviewVerdicts(
      verdicts,
      bundle,
      new Map([
        ['sig-1', ['fact:1']],
        ['sig-2', ['fact:0', 'fact:1']],
      ]),
    );
    expect(admissions.map((admission) => admission.reason)).toEqual(['ok', 'ok']);
    expect(admissions[0]!.draft?.statement).toBe('unsupported-claim mechanical statement');
  });

  it('rejects a confirmation whose own benign answer still fits the facts', () => {
    const bundle = verifiedBundle();
    const signal = bundle.signals[0]!;
    bundle.signals = [
      {
        ...signal,
        reviewPolicy: {
          ...signal.reviewPolicy,
          evidenceRequirements: {
            requiresRoles: [],
            minimumSupportingFacts: 1,
            confusableWith: ['a faithful paraphrase'],
            rejectIf: [],
          },
        },
      },
    ];
    const [verdict] = parseDecisionReviewAnswers(
      answers({
        [verdictQuestionKey(0)]: 'confirmed',
        [benignQuestionKey(0)]: 'b1',
      }),
      bundle,
    );

    expect(verdict!.caseAssessment).toBe('no_supported_issue_present');
    expect(verdict!.evidence).toMatchObject({
      normalExplanation: 'a faithful paraphrase',
      normalExplanationRuledOut: false,
      evidenceSufficiency: 'insufficient',
    });
    expect(
      admitReviewVerdicts([verdict!], bundle, new Map([['sig-1', ['fact:1']]]))[0]!.reason,
    ).toBe('assessment_not_supported');
  });

  it('maps a reclassify choice onto the allowed built-in category', () => {
    const bundle = verifiedBundle();
    const [, verdict] = parseDecisionReviewAnswers(
      answers({
        [verdictQuestionKey(1)]: 'reclassify:invalid-tool-precondition',
        [benignQuestionKey(1)]: 'none',
      }),
      bundle,
    );

    expect(verdict).toMatchObject({
      signalId: 'sig-2',
      disposition: 'reclassified',
      categoryKey: 'invalid-tool-precondition',
      findingStatement: 'tool-result-misread mechanical statement',
    });
  });

  it('fails closed on an unknown or unauthorized choice', () => {
    const bundle = verifiedBundle();
    const verdicts = parseDecisionReviewAnswers(
      answers({
        [verdictQuestionKey(0)]: 'reclassify:goal-misunderstood',
        [benignQuestionKey(0)]: 'none',
        [verdictQuestionKey(1)]: 'not-a-disposition',
        [benignQuestionKey(1)]: 'none',
      }),
      bundle,
    );
    expect(verdicts.map((verdict) => verdict.disposition)).toEqual([
      'inconclusive',
      'inconclusive',
    ]);
  });

  it('never publishes an unclosed lexical lead, which has no mechanical statement', () => {
    const bundle = makeReviewBundle();
    const [verdict] = parseDecisionReviewAnswers(
      answers({
        [verdictQuestionKey(0)]: 'confirmed',
        [benignQuestionKey(0)]: 'none',
      }),
      { ...bundle, signals: [bundle.signals[0]!] },
    );
    expect(verdict!.disposition).toBe('inconclusive');
  });

  it('keeps a dismissal and records the model confidence for audit', () => {
    const bundle = verifiedBundle();
    const [verdict] = parseDecisionReviewAnswers(
      {
        [verdictQuestionKey(0)]: { type: 'choice', choice: 'dismissed', confidence: 0.82 },
      },
      { ...bundle, signals: [bundle.signals[0]!] },
    );
    expect(verdict).toMatchObject({
      disposition: 'dismissed',
      caseAssessment: 'no_supported_issue_present',
      confidence: 0.82,
    });
  });

  it('throws when the provider returned no answers', () => {
    expect(() => parseDecisionReviewAnswers(undefined, verifiedBundle())).toThrow(/answers/);
  });
});
