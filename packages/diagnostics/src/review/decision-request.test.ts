import { describe, expect, it } from 'vitest';
import {
  benignQuestionKey,
  buildDecisionReviewRequest,
  verdictQuestionKey,
} from './decision-request.js';
import { buildReviewRequest } from './review-request.js';
import { makeReviewBundle } from '../__fixtures__/review-bundle.js';

describe('buildDecisionReviewRequest', () => {
  it('asks one verdict and one benign question per signal over the same neutral payload', () => {
    const bundle = makeReviewBundle();
    const state = buildReviewRequest(bundle).user;
    const request = buildDecisionReviewRequest(bundle, state)!;

    expect(Object.keys(request.questions)).toEqual([
      verdictQuestionKey(0),
      benignQuestionKey(0),
      verdictQuestionKey(1),
      benignQuestionKey(1),
    ]);
    // The decision state keeps the neutral payload and adds each signal's own
    // evidence facts so a decision model does not have to resolve id links.
    const payload = JSON.parse(request.state);
    expect(payload.conversationId).toBe('conversation-1');
    expect(payload.signals[0].signalId).toBe('sig-1');
    expect(payload.signals[0].evidenceFacts).toEqual([
      expect.objectContaining({
        factId: 'fact:1',
        evidenceRole: 'claim',
        content: 'The price is $999',
      }),
    ]);
    expect(
      payload.signals[1].evidenceFacts?.map((fact: { factId: string }) => fact.factId),
    ).toEqual(['fact:0', 'fact:1']);
    // Detector provenance stays out of the model-visible payload.
    expect(payload.signals[0].mechanicalStatement).toBeUndefined();
    expect(payload.signals[0].title).toBeUndefined();
    expect(payload.signals[0].categoryKey).toBeUndefined();
  });

  it('projects the review policy into verdict criteria, including allowed reclassifications', () => {
    const bundle = makeReviewBundle();
    const request = buildDecisionReviewRequest(bundle, buildReviewRequest(bundle).user)!;
    const verdict = request.questions[verdictQuestionKey(1)]!;
    expect(verdict.type).toBe('choice');
    expect(verdict.instructions).toContain('state.signals[1]');
    expect(verdict.instructions).toContain(
      makeReviewBundle().signals[1]!.reviewPolicy.reviewQuestion,
    );
    expect(Object.keys(verdict.criteria ?? {})).toEqual(
      expect.arrayContaining([
        'confirmed',
        'dismissed',
        'inconclusive',
        'reclassify:invalid-tool-precondition',
      ]),
    );

    const benign = request.questions[benignQuestionKey(1)]!;
    expect(Object.keys(benign.criteria ?? {})).toEqual(['none', 'uncertain']);
  });

  it('has nothing to ask when no signal needs adjudication', () => {
    const bundle = { ...makeReviewBundle(), signals: [] };
    expect(buildDecisionReviewRequest(bundle, buildReviewRequest(bundle).user)).toBeNull();
  });
});
