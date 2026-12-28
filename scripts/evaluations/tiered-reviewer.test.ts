import { describe, expect, it } from 'vitest';
import { TieredSignalReviewer } from './tiered-reviewer.js';
import type {
  ReviewBundle,
  ReviewSignalView,
  SignalVerdict,
  SignalVerdictDecision,
} from '../../packages/checks/src/review/schema.js';
import type { ReviewOutput } from '../../packages/checks/src/review/review-response.js';
import type { SignalReviewer } from '../../packages/checks/src/review/schema.js';

function makeBundle(signalIds: readonly string[]): ReviewBundle {
  return {
    conversationId: 'conv-tiered',
    facts: [],
    trajectoryContext: {} as ReviewBundle['trajectoryContext'],
    signals: signalIds.map((signalId) => ({ signalId }) as ReviewSignalView),
    signalEvidenceLinks: signalIds.map(
      (signalId) => ({ signalId }) as ReviewBundle['signalEvidenceLinks'][number],
    ),
    structuralRelations: [],
    policyVersion: 'v',
    discoveryPolicy: 'candidates_only',
    discoverableCategories: [],
  };
}

function verdict(
  signalId: string,
  disposition: SignalVerdictDecision,
  confidence?: number,
): SignalVerdict {
  return {
    signalId,
    disposition,
    causalRole: 'independent',
    parentSignalId: null,
    findingStatement: '',
    ...(confidence !== undefined ? { confidence } : {}),
  } as SignalVerdict;
}

interface RecordingReviewer extends SignalReviewer {
  calls: ReviewBundle[];
}

function reviewerThat(respond: (bundle: ReviewBundle) => ReviewOutput): RecordingReviewer {
  const calls: ReviewBundle[] = [];
  return {
    calls,
    async evaluate(input) {
      calls.push(input.bundle);
      return respond(input.bundle);
    },
  };
}

function output(verdicts: SignalVerdict[]): ReviewOutput {
  return { verdicts, reviewerRefs: [], metadata: {} };
}

describe('TieredSignalReviewer', () => {
  it('keeps the fast verdict and never calls full when fast closes every signal', async () => {
    const fast = reviewerThat(() => output([verdict('s1', 'confirmed', 0.9)]));
    const full = reviewerThat(() => output([]));
    const reviewer = new TieredSignalReviewer({ fast, full });

    const result = await reviewer.evaluate({ bundle: makeBundle(['s1']), model: 'judge' });

    expect(fast.calls).toHaveLength(1);
    expect(full.calls).toHaveLength(0);
    expect(result.verdicts.map((v) => [v.signalId, v.disposition])).toEqual([['s1', 'confirmed']]);
    expect(result.metadata.reviewedTier).toBe('fast');
  });

  it('escalates an inconclusive fast signal to full and merges both passes', async () => {
    const fast = reviewerThat(() =>
      output([verdict('s1', 'confirmed', 0.9), verdict('s2', 'inconclusive')]),
    );
    const full = reviewerThat((bundle) =>
      output(bundle.signals.map((signal) => verdict(signal.signalId, 'confirmed', 0.95))),
    );
    const reviewer = new TieredSignalReviewer({ fast, full });

    const result = await reviewer.evaluate({ bundle: makeBundle(['s1', 's2']), model: 'judge' });

    expect(full.calls).toHaveLength(1);
    // The escalation bundle carries only the unresolved signal.
    expect(full.calls[0]?.signals.map((signal) => signal.signalId)).toEqual(['s2']);
    expect(result.verdicts.map((v) => [v.signalId, v.disposition])).toEqual([
      ['s1', 'confirmed'],
      ['s2', 'confirmed'],
    ]);
    expect(result.metadata.escalatedCount).toBe(1);
  });

  it('stops escalating at the budget and reports the remaining signals as exhausted', async () => {
    const fast = reviewerThat(() =>
      output(['s1', 's2', 's3'].map((id) => verdict(id, 'inconclusive'))),
    );
    const full = reviewerThat((bundle) =>
      output(bundle.signals.map((signal) => verdict(signal.signalId, 'confirmed', 0.95))),
    );
    const reviewer = new TieredSignalReviewer({
      fast,
      full,
      maxEscalations: 1,
    });

    const result = await reviewer.evaluate({
      bundle: makeBundle(['s1', 's2', 's3']),
      model: 'judge',
    });

    expect(full.calls[0]?.signals.map((signal) => signal.signalId)).toEqual(['s1']);
    expect(result.metadata.budgetExhaustedSignalIds).toEqual(['s2', 's3']);
    expect(result.verdicts.map((v) => [v.signalId, v.disposition])).toEqual([
      ['s1', 'confirmed'],
      ['s2', 'inconclusive'],
      ['s3', 'inconclusive'],
    ]);
  });

  it('starts directly at full when no fast reviewer is configured', async () => {
    const full = reviewerThat(() => output([verdict('s1', 'confirmed', 0.95)]));
    const reviewer = new TieredSignalReviewer({ full });

    const result = await reviewer.evaluate({ bundle: makeBundle(['s1']), model: 'judge' });

    expect(full.calls).toHaveLength(1);
    expect(full.calls[0]?.signals.map((signal) => signal.signalId)).toEqual(['s1']);
    expect(result.verdicts.map((v) => [v.signalId, v.disposition])).toEqual([['s1', 'confirmed']]);
  });

  it('escalates a confirmed fast verdict whose confidence is below the threshold', async () => {
    const fast = reviewerThat(() => output([verdict('s1', 'confirmed', 0.5)]));
    const full = reviewerThat(() => output([verdict('s1', 'confirmed', 0.95)]));
    const reviewer = new TieredSignalReviewer({ fast, full });

    const result = await reviewer.evaluate({ bundle: makeBundle(['s1']), model: 'judge' });

    expect(full.calls).toHaveLength(1);
    expect(result.verdicts[0]?.confidence).toBe(0.95);
  });
});
