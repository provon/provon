import { describe, expect, it } from 'vitest';
import { diagnosticSignalFixture } from '../__fixtures__/diagnostic-signal.js';
import type { DiagnosticEvidenceRef } from '../trajectory/model.js';
import { dedupeSignals, signalDedupKey } from './signal-normalization.js';

function evidence(eventId: string): DiagnosticEvidenceRef {
  return { eventId, traceId: null, spanId: null, stepIndex: null, source: 'span' };
}

function anchorAt(eventId: string) {
  return {
    conversationId: null,
    eventId,
    traceId: null,
    spanId: null,
    stepIndex: null,
    source: 'span' as const,
    quotes: [],
    coverage: { sampledStepCount: 0, totalStepCount: 0, omittedStepCount: 0 },
  };
}

describe('signal normalization', () => {
  it('merges only the same predicate on the same task identity', () => {
    const a = diagnosticSignalFixture({
      id: 'a',
      categoryKey: 'plan-step-omitted',
      metadata: { taskIdentity: 'price_x100|researcher|' },
    });
    const b = diagnosticSignalFixture({
      id: 'b',
      categoryKey: 'plan-step-omitted',
      metadata: { taskIdentity: 'price_x100|researcher|' },
    });
    expect(signalDedupKey(a)).toBe(signalDedupKey(b));
    expect(dedupeSignals([a, b])).toHaveLength(1);
  });

  it('keeps signals with different task identities', () => {
    const a = diagnosticSignalFixture({
      id: 'a',
      categoryKey: 'plan-step-omitted',
      metadata: { taskIdentity: 'price_x100|researcher|' },
    });
    const b = diagnosticSignalFixture({
      id: 'b',
      categoryKey: 'plan-step-omitted',
      metadata: { taskIdentity: 'warranty_y200|researcher|' },
    });
    expect(dedupeSignals([a, b])).toHaveLength(2);
  });

  it('uses signal identity when no task identity exists', () => {
    const a = diagnosticSignalFixture({ id: 'a', categoryKey: 'runtime-interruption' });
    const b = diagnosticSignalFixture({ id: 'b', categoryKey: 'runtime-interruption' });
    expect(signalDedupKey(a)).not.toBe(signalDedupKey(b));
    expect(dedupeSignals([a, b])).toHaveLength(2);
  });

  describe('safe same-category cross-detector merging', () => {
    it('merges two same-category detectors that share the primary anchor event', () => {
      const a = diagnosticSignalFixture({
        id: 'a',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-tool'),
        evidenceRefs: [evidence('evt-tool')],
      });
      const b = diagnosticSignalFixture({
        id: 'b',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-tool'),
        evidenceRefs: [evidence('evt-tool')],
      });
      expect(dedupeSignals([a, b])).toHaveLength(1);
    });

    it('keeps the richer-evidence signal and unions refs when merging', () => {
      const a = diagnosticSignalFixture({
        id: 'a',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-tool'),
        evidenceRefs: [evidence('evt-tool'), evidence('evt-context')],
      });
      const b = diagnosticSignalFixture({
        id: 'b',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-tool'),
        evidenceRefs: [evidence('evt-tool')],
      });
      const [merged] = dedupeSignals([a, b]);
      expect(merged?.id).toBe('a'); // richer evidence base wins
      expect(merged?.evidenceRefs.map((ref) => ref.eventId)).toEqual(['evt-tool', 'evt-context']);
    });

    it('merges when one detector’s evidence is contained in the other (same observation, more context)', () => {
      const a = diagnosticSignalFixture({
        id: 'a',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-root'),
        evidenceRefs: [evidence('evt-root'), evidence('e1'), evidence('e2')],
      });
      const b = diagnosticSignalFixture({
        id: 'b',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-root'),
        evidenceRefs: [evidence('evt-root')],
      });
      // b's evidence is contained in a's -> same observation, keep the richer a.
      expect(dedupeSignals([a, b])).toHaveLength(1);
    });

    it('does NOT merge two observations that each carry their own distinct event even when they share a precondition', () => {
      // Mirrors the read-only detector: two mutations share the constraint
      // precondition but are independent violations on different tools.
      const a = diagnosticSignalFixture({
        id: 'a',
        categoryKey: 'constraint-violated',
        anchor: anchorAt('evt-constraint'),
        evidenceRefs: [evidence('evt-constraint'), evidence('apply_patch')],
      });
      const b = diagnosticSignalFixture({
        id: 'b',
        categoryKey: 'constraint-violated',
        anchor: anchorAt('evt-constraint'),
        evidenceRefs: [evidence('evt-constraint'), evidence('write_file')],
      });
      expect(dedupeSignals([a, b])).toHaveLength(2);
    });

    it('does NOT merge independent problems on different tasks even when they share an anchor', () => {
      const a = diagnosticSignalFixture({
        id: 'a',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-tool'),
        evidenceRefs: [evidence('evt-tool')],
        metadata: { taskIdentity: 'price_x100|researcher|' },
      });
      const b = diagnosticSignalFixture({
        id: 'b',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-tool'),
        evidenceRefs: [evidence('evt-tool')],
        metadata: { taskIdentity: 'warranty_y200|researcher|' },
      });
      expect(dedupeSignals([a, b])).toHaveLength(2);
    });

    it('does NOT merge when evidence overlap is too thin (clean counterexample)', () => {
      const a = diagnosticSignalFixture({
        id: 'a',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-a'),
        evidenceRefs: [evidence('evt-a'), evidence('e1')],
      });
      const b = diagnosticSignalFixture({
        id: 'b',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-b'),
        evidenceRefs: [evidence('evt-b'), evidence('e1')],
      });
      expect(dedupeSignals([a, b])).toHaveLength(2);
    });

    it('does NOT merge across categories even when they share the anchor event', () => {
      const a = diagnosticSignalFixture({
        id: 'a',
        categoryKey: 'runtime-interruption',
        anchor: anchorAt('evt-tool'),
        evidenceRefs: [evidence('evt-tool')],
      });
      const b = diagnosticSignalFixture({
        id: 'b',
        categoryKey: 'unsupported-claim',
        anchor: anchorAt('evt-tool'),
        evidenceRefs: [evidence('evt-tool')],
      });
      expect(dedupeSignals([a, b])).toHaveLength(2);
    });

    it('keeps the confirmed-eligible tier when merging a mechanical signal with a richer lexical lead', () => {
      // Regression: a mechanical/confirmed base vs a lexical-lead sibling that
      // cites one extra event. The lead's extra corroboration must NOT demote
      // the confirmed signal.
      const mechanical = diagnosticSignalFixture({
        id: 'mech',
        categoryKey: 'plan-step-omitted',
        evidenceKind: 'mechanical_predicate',
        evidenceRefs: [evidence('assistant_137')],
      });
      const lead = diagnosticSignalFixture({
        id: 'lead',
        categoryKey: 'plan-step-omitted',
        evidenceKind: 'lexical_lead',
        evidenceRefs: [evidence('assistant_137'), evidence('tool_136')],
      });
      const [merged] = dedupeSignals([mechanical, lead]);
      expect(merged).toBeDefined();
      expect(merged?.evidenceKind).toBe('mechanical_predicate'); // confirmed tier kept
      expect(merged?.id).toBe('mech');
      expect(merged?.evidenceRefs.map((ref) => ref.eventId).sort()).toEqual([
        'assistant_137',
        'tool_136',
      ]);
    });

    it('does NOT auto-promote two pure lexical leads into a confirmable tier when merged', () => {
      const leadA = diagnosticSignalFixture({
        id: 'lead-a',
        categoryKey: 'plan-step-omitted',
        evidenceKind: 'lexical_lead',
        evidenceRefs: [evidence('evt-a')],
      });
      const leadB = diagnosticSignalFixture({
        id: 'lead-b',
        categoryKey: 'plan-step-omitted',
        evidenceKind: 'lexical_lead',
        evidenceRefs: [evidence('evt-a'), evidence('evt-extra')],
      });
      const [merged] = dedupeSignals([leadA, leadB]);
      expect(merged).toBeDefined();
      expect(merged?.evidenceKind).toBe('lexical_lead'); // stays a lead, not confirmed
    });

    it('preserves a verifiable_predicate base over a lexical lead on merge', () => {
      const verifiable = diagnosticSignalFixture({
        id: 'ver',
        categoryKey: 'plan-step-omitted',
        evidenceKind: 'verifiable_predicate',
        evidenceRefs: [evidence('assistant_137')],
      });
      const lead = diagnosticSignalFixture({
        id: 'lead',
        categoryKey: 'plan-step-omitted',
        evidenceKind: 'lexical_lead',
        evidenceRefs: [evidence('assistant_137'), evidence('tool_136')],
      });
      const [merged] = dedupeSignals([verifiable, lead]);
      expect(merged?.evidenceKind).toBe('verifiable_predicate');
      expect(merged?.id).toBe('ver');
    });
  });
});
