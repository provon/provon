import { describe, expect, it } from 'vitest';
import { buildCue } from '../index.js';
import {
  assistantMessage,
  makeDetectorInput,
  toolResult,
} from '../__fixtures__/trajectory-events.js';
import type { EvidenceCue, DetectorContext } from '../index.js';
import { countContradictionDetector } from './count-contradiction.js';

function run(events: Parameters<typeof makeDetectorInput>[0], finalAnswer: string) {
  const input = makeDetectorInput(events, { finalAnswer });
  const cues: EvidenceCue[] = [];
  const ctx: DetectorContext = {
    trajectory: input.trajectory,
    ledger: input.ledger,
    env: input.env,
    cue: (c) => cues.push(buildCue(input.trajectory, countContradictionDetector.key, c)),
  };
  return { observations: countContradictionDetector.evaluate(ctx), cues };
}

describe('countContradictionDetector', () => {
  it('closes a cardinality observation when the claim count contradicts the collection', () => {
    const { observations } = run(
      [
        toolResult(1, 'list_orders', {
          orders: [{ id: 'o1' }, { id: 'o2' }, { id: 'o3' }],
        }),
        assistantMessage(2, 'There are 2 orders.'),
      ],
      'There are 2 orders.',
    );

    expect(observations).toHaveLength(1);
    const obs = observations[0]!;
    expect(obs.categoryKey).toBe('tool-result-misread');
    expect(obs.title).toContain('count');
    expect(obs.summary).toContain('3 matching entries');
    expect(obs.summary).toContain('reported 2');
    expect(obs.assertion).toMatchObject({ kind: 'cardinality', expected: 3 });
    expect(obs.basis).toBeTruthy();
    // No legacy scoring / remediation baggage.
    expect((obs as Record<string, unknown>).remediationHint).toBeUndefined();
    expect((obs as Record<string, unknown>).score).toBeUndefined();
  });

  it('stays silent when the claim count matches the structured result', () => {
    const { observations, cues } = run(
      [
        toolResult(1, 'catalog', { items: [{ id: 'a' }, { id: 'b' }] }),
        assistantMessage(2, 'There are 2 items.'),
      ],
      'There are 2 items.',
    );
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });

  it('does not bind an orders count claim to an unrelated collection', () => {
    const { observations } = run(
      [
        toolResult(1, 'get_user_details', {
          user: {
            user_id: 'u-1',
            payment_methods: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }],
          },
        }),
        assistantMessage(2, 'You have 2 orders for this user.'),
      ],
      'You have 2 orders for this user.',
    );
    expect(observations).toHaveLength(0);
  });

  it('downgrades an enumerated-subset count suspicion to a cue instead of an observation', () => {
    // The claim names concrete member ids all present in the result: the claimed
    // count selects a subset, which cannot be proven to be a misread on the
    // cardinality alone. The rule emits a numeric cue and no observation.
    const { observations, cues } = run(
      [
        toolResult(1, 'list_orders', {
          orders: [{ id: 'ORD-1001' }, { id: 'ORD-1002' }, { id: 'ORD-1003' }],
        }),
        assistantMessage(2, 'I found 2 orders: ORD-1001 and ORD-1002.'),
      ],
      'I found 2 orders: ORD-1001 and ORD-1002.',
    );
    expect(observations).toHaveLength(0);
    expect(cues.length).toBeGreaterThan(0);
    expect(cues[0]!.marker).toBe('unsupported_claim_wording');
    expect(cues[0]!.payload).toMatchObject({ countMismatchSuspicion: true });
  });
});
