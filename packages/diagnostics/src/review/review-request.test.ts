import { describe, expect, it } from 'vitest';
import { buildReviewRequest } from './review-request.js';
import { makeReviewBundle } from '../__fixtures__/review-bundle.js';

describe('buildReviewRequest', () => {
  it('sends only neutral signal fields, no detector provenance or rule conclusions', () => {
    const request = buildReviewRequest(makeReviewBundle());
    const user = JSON.parse(request.user) as {
      signals: Record<string, unknown>[];
      trajectoryContext: {
        items: Array<Record<string, unknown>>;
      };
      facts?: unknown;
      taskCriteria?: unknown;
    };

    expect(user.facts).toBeUndefined();
    expect(user.trajectoryContext.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'message', factId: 'fact:0' }),
        expect.objectContaining({ type: 'message', factId: 'fact:1' }),
      ]),
    );
    expect(user.signals).toHaveLength(2);
    const numericSignal = user.signals.find(
      (s) => (s as { reviewPolicy: { family: string } }).reviewPolicy.family === 'numeric_values',
    )!;
    // Neutral observations are present in the facts bag.
    expect((numericSignal as { facts: Record<string, unknown> }).facts).toMatchObject({
      claimedValue: 999,
      actualValue: 0,
    });
    // Structural family and review policy are attached.
    expect(numericSignal).toHaveProperty('signalId');
    expect(numericSignal).toHaveProperty('reviewPolicy');
    // Provenance and rule anchors are stripped.
    expect(numericSignal).not.toHaveProperty('directFactRefs');
    expect(numericSignal).not.toHaveProperty('dependencyFactRefs');
    // The detector's own category/severity/title never leak at top level.
    for (const key of ['categoryKey', 'severity', 'title', 'summary', 'score', 'confidence']) {
      expect(numericSignal).not.toHaveProperty(key);
    }

    expect(request.system).toContain('confirmed');
    expect(request.system).toContain('signalId');
    expect(request.system).toContain('supportingFactIds');
    expect(request.system).toContain('Return JSON only');
    expect(request.system).toContain('Agent self-report, parent ledger, and progress narration');
    expect(request.system).toContain('allowedFactIds');
    expect(request.system).toContain('without a parentRefId');
    for (const signal of user.signals) {
      const bundle = makeReviewBundle();
      expect(signal.allowedFactIds).toEqual([
        ...new Set(
          bundle.signalEvidenceLinks
            .filter((link) => link.signalId === signal.signalId)
            .map((link) => link.factId),
        ),
      ]);
    }
  });
});
