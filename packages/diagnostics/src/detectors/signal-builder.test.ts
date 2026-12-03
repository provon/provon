import { describe, expect, it } from 'vitest';
import {
  diagnosticEventFixture,
  diagnosticTrajectoryFixture,
} from '../__fixtures__/diagnostic-trajectory.js';
import { buildSignal } from './signal-builder.js';

describe('buildSignal handoff population', () => {
  it('fills the evidence-chain / aggregation / tool-lifecycle handoff from the anchor event', () => {
    const anchorEvent = diagnosticEventFixture({
      eventId: 'anchor-event',
      kind: 'tool_result',
      sequence: 1,
      toolName: 'search',
      status: 'error',
      isMutationStep: false,
      participantRole: 'tool',
    });
    const trajectory = diagnosticTrajectoryFixture([anchorEvent]);

    const signal = buildSignal(trajectory, trajectory.conversationId, {
      categoryKey: 'tool-result-misread',
      signalSignature: 'some_misread',
      severity: 'medium',
      score: 0.5,
      confidence: 0.5,
      title: 't',
      summary: 's',
      diagnosticRationale: null,
      remediationHint: null,
      evidenceRefs: anchorEvent.evidenceRefs,
      anchorNode: anchorEvent,
    });

    expect(signal.handoff.aggregationKey).toBe('tool-result-misread:some_misread');
    expect(signal.handoff.evidenceChain.length).toBeGreaterThan(0);
    expect(signal.handoff.anchor?.eventId).toBe('anchor-event');
    expect(signal.handoff.tool).toMatchObject({
      role: 'tool',
      outcome: 'error',
      sideEffect: 'read_only',
    });
  });

  it('derives a mutation side-effect when the anchor event mutated state', () => {
    const mutationEvent = diagnosticEventFixture({
      eventId: 'mut-event',
      kind: 'tool_result',
      sequence: 1,
      toolName: 'apply_patch',
      status: 'ok',
      isMutationStep: true,
    });
    const trajectory = diagnosticTrajectoryFixture([mutationEvent]);
    const signal = buildSignal(trajectory, trajectory.conversationId, {
      categoryKey: 'plan-step-omitted',
      signalSignature: 'x',
      severity: 'low',
      score: 0.4,
      confidence: 0.4,
      title: 't',
      summary: 's',
      diagnosticRationale: null,
      remediationHint: null,
      evidenceRefs: mutationEvent.evidenceRefs,
      anchorNode: mutationEvent,
    });
    expect(signal.handoff.tool?.sideEffect).toBe('mutates_external_state');
  });
});
