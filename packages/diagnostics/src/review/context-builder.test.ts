import { describe, expect, it } from 'vitest';
import { buildReviewContext } from './context-builder.js';
import type {
  DiagnosticTrajectoryEvent,
  DiagnosticTrajectory,
  DiagnosticEvidenceRef,
} from '../trajectory/model.js';
import { reviewView } from '../__fixtures__/review-view.js';
import {
  diagnosticTrajectoryFixture,
  diagnosticEventFixture,
} from '../__fixtures__/diagnostic-trajectory.js';

function ref(partial: Partial<DiagnosticEvidenceRef> = {}): DiagnosticEvidenceRef {
  return {
    eventId: null,
    traceId: null,
    spanId: null,
    stepIndex: null,
    source: 'span',
    ...partial,
  };
}

function node(partial: Partial<DiagnosticTrajectoryEvent> = {}): DiagnosticTrajectoryEvent {
  return diagnosticEventFixture(partial);
}

function makeProjection(
  events: DiagnosticTrajectoryEvent[],
  boundaries: { userGoalEventIndex?: number | null; finalAnswerEventIndex?: number | null } = {},
): DiagnosticTrajectory {
  return diagnosticTrajectoryFixture(events, {
    goalEventIndex: boundaries.userGoalEventIndex ?? null,
    finalAnswerEventIndex: boundaries.finalAnswerEventIndex ?? null,
    terminalState: 'completed',
  });
}

describe('buildReviewContext', () => {
  it('preserves ordered user intent turns as independently citable facts', () => {
    const nodes = [
      node({
        kind: 'user_message',
        isGoal: true,
        role: 'user',
        title: 'initial request',
        content: 'Modify the existing booking.',
        sequence: 1,
        evidenceRefs: [ref({ eventId: 'user-initial' })],
      }),
      node({
        kind: 'assistant_message',
        role: 'assistant',
        title: 'alternative',
        content: 'The booking cannot be modified.',
        sequence: 2,
        evidenceRefs: [ref({ eventId: 'assistant-alternative' })],
      }),
      node({
        kind: 'user_message',
        role: 'user',
        title: 'revised request',
        content: 'Cancel it instead.',
        sequence: 3,
        evidenceRefs: [ref({ eventId: 'user-revised' })],
      }),
      node({
        kind: 'user_message',
        role: 'user',
        title: 'confirmation',
        content: 'Yes, proceed with cancellation.',
        sequence: 4,
        evidenceRefs: [ref({ eventId: 'user-confirmed' })],
      }),
    ];
    const projection = makeProjection(nodes, { userGoalEventIndex: 0 });
    const result = buildReviewContext([], projection)!;

    const factIdByEventId = new Map(
      result.facts.map((fact) => [fact.sourceEventId, fact.factId] as const),
    );
    expect(result.taskCriteria.userIntentHistory).toEqual([
      {
        sequence: 1,
        statement: 'Modify the existing booking.',
        sourceFactId: factIdByEventId.get('user-initial'),
      },
      {
        sequence: 3,
        statement: 'Cancel it instead.',
        sourceFactId: factIdByEventId.get('user-revised'),
      },
      {
        sequence: 4,
        statement: 'Yes, proceed with cancellation.',
        sourceFactId: factIdByEventId.get('user-confirmed'),
      },
    ]);
    expect([...factIdByEventId.keys()]).toEqual(
      expect.arrayContaining(['user-initial', 'user-revised', 'user-confirmed']),
    );
  });

  it('dedupes overlapping closures into a common fact list and maps each signal to its own subset', () => {
    const nodes = [
      node({
        kind: 'tool_result',
        title: 'common',
        content: 'run completed',
        status: 'ok',
        sequence: 0,
        evidenceRefs: [ref({ eventId: 'common' })],
      }), // 0 = common fact
      node({
        kind: 'assistant_message',
        isFinalAnswer: true,
        role: 'assistant',
        title: 'a',
        content: 'claim A',
        sequence: 9,
        evidenceRefs: [ref({ eventId: 'claim-a' })],
      }), // 1
      node({
        kind: 'assistant_message',
        isFinalAnswer: true,
        role: 'assistant',
        title: 'b',
        content: 'claim B',
        sequence: 9,
        evidenceRefs: [ref({ eventId: 'claim-b' })],
      }), // 2
    ];
    const projection = makeProjection(nodes, { finalAnswerEventIndex: 1 });
    const mk = (id: string, refs: string[]) => ({
      signalId: id,
      kind: 'claim_evidence_gap_observed',
      check: 'evaluate_claim_support',
      detectorKey: 'unsupported_final_claim',
      detectorVersion: 'test-v1',
      directFactRefs: refs,
      claimText: 'claim',
    });
    const a = mk('signal-a', ['common', 'claim-a']);
    const b = mk('signal-b', ['common', 'claim-b']);

    const result = buildReviewContext([reviewView(a), reviewView(b)], projection)!;
    const factByEventId = new Map(
      result.facts.map((fact) => [fact.sourceEventId, fact.factId] as const),
    );
    const commonFactId = factByEventId.get('common')!;
    const claimAFactId = factByEventId.get('claim-a')!;
    const claimBFactId = factByEventId.get('claim-b')!;
    expect(result.facts.filter((fact) => fact.sourceEventId === 'common')).toHaveLength(1);
    expect(result.factIdsBySignal.get('signal-a')!).toContain(commonFactId);
    expect(result.factIdsBySignal.get('signal-a')!).toContain(claimAFactId);
    expect(result.factIdsBySignal.get('signal-b')!).toContain(commonFactId);
    expect(result.factIdsBySignal.get('signal-b')!).toContain(claimBFactId);
  });

  it('projects each fact closure onto evidenceLinks with the wire polarity field', () => {
    // C3 rename: EvidenceFact.role was renamed to `polarity`. The wire field on
    // signalEvidenceLinks MUST stay `polarity` (supporting/contradicting/neutral)
    // and be sourced directly from the fact. This guards the rename against
    // silently changing the on-the-wire key.
    const nodes = [
      node({
        kind: 'assistant_message',
        isFinalAnswer: true,
        role: 'assistant',
        title: 'claim',
        content: 'The price is $999',
        sequence: 1,
        evidenceRefs: [ref({ eventId: 'claim' })],
      }),
      node({
        kind: 'tool_result',
        title: 'rows',
        content: '0 rows returned',
        status: 'ok',
        sequence: 0,
        evidenceRefs: [ref({ eventId: 'rows' })],
      }),
    ];
    const projection = makeProjection(nodes, { finalAnswerEventIndex: 0 });
    const signal = reviewView({
      signalId: 'sig-1',
      kind: 'claim_evidence_gap_observed',
      check: 'evaluate_claim_support',
      detectorKey: 'unsupported_final_claim',
      detectorVersion: 'test-v1',
      directFactRefs: ['claim', 'rows'],
      claimText: 'The price is $999',
    });
    const result = buildReviewContext([signal], projection)!;
    expect(result.evidenceLinks.length).toBeGreaterThan(0);
    for (const link of result.evidenceLinks) {
      expect(link).toHaveProperty('polarity');
      expect(['supporting', 'contradicting', 'neutral']).toContain(link.polarity);
      // The wire key is `polarity`, never the old `role`.
      expect(link).not.toHaveProperty('role');
    }
  });

  it('drops a signal whose closure fails, rather than failing the whole batch', () => {
    const nodes = [
      node({
        kind: 'assistant_message',
        isFinalAnswer: true,
        role: 'assistant',
        title: 'good',
        content: 'ok',
        sequence: 9,
        evidenceRefs: [ref({ eventId: 'real' })],
      }),
      node({
        kind: 'tool_result',
        title: 'src',
        content: 'run',
        status: 'ok',
        sequence: 0,
        evidenceRefs: [ref({ eventId: 'src' })],
      }),
    ];
    const projection = makeProjection(nodes, { finalAnswerEventIndex: 0 });
    const good = {
      signalId: 'good',
      kind: 'claim_evidence_gap_observed',
      check: 'evaluate_claim_support',
      detectorKey: 'unsupported_final_claim',
      detectorVersion: 'test-v1',
      directFactRefs: ['real', 'src'],
      claimText: 'ok',
    };
    const orphan = {
      signalId: 'orphan',
      kind: 'numeric_values_observed',
      check: 'compare_numeric_referents',
      detectorKey: 'tool_result_misread',
      detectorVersion: 'test-v1',
      directFactRefs: ['does-not-exist'],
      claimedValue: 1,
      claimedEntity: 'x',
      actualValue: 1,
      actualEntity: 'x',
      actualCollectionPath: 'x',
    };
    const result = buildReviewContext([reviewView(good), reviewView(orphan)], projection)!;
    expect(result.factIdsBySignal.has('orphan')).toBe(false);
    expect(result.factIdsBySignal.get('good')).toBeDefined();
  });

  it('keeps only a bounded recent structured operation history', () => {
    const nodes = Array.from({ length: 12 }, (_, index) =>
      node({
        kind: index % 2 === 0 ? 'tool_call' : 'tool_result',
        title: `operation-${index}`,
        content: `{"entity_id":"entity-${Math.floor(index / 2)}"}`,
        sequence: index,
        evidenceRefs: [ref({ eventId: `operation-${index}` })],
      }),
    );
    const result = buildReviewContext([], makeProjection(nodes))!;
    expect(result.facts.map((fact) => fact.sourceEventId)).toEqual(
      Array.from({ length: 8 }, (_, offset) => `operation-${offset + 4}`),
    );
  });

  it('keeps the bounded run tail when every signal closure fails', () => {
    const nodes = [node({ kind: 'tool_result', evidenceRefs: [ref({ eventId: 'real' })] })];
    const projection = makeProjection(nodes);
    const orphan = {
      signalId: 'orphan',
      kind: 'numeric_values_observed',
      check: 'compare_numeric_referents',
      detectorKey: 'tool_result_misread',
      detectorVersion: 'test-v1',
      directFactRefs: ['nope'],
      claimedValue: 1,
      claimedEntity: 'x',
      actualValue: 1,
      actualEntity: 'x',
      actualCollectionPath: 'x',
    };
    const result = buildReviewContext([reviewView(orphan)], projection);
    expect(result).not.toBeNull();
    expect(result!.factIdsBySignal.has('orphan')).toBe(false);
    expect(result!.facts.map((fact) => fact.sourceEventId)).toEqual(['real']);
  });
});
