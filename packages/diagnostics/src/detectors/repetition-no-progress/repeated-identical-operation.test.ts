import { describe, expect, it } from 'vitest';
import {
  buildDetectorInput,
  makeFixtureTrajectory,
  toolCallStep,
} from '../__fixtures__/trajectory.js';
import { toolResult } from '../__fixtures__/trajectory-events.js';
import type { DetectorInput } from '../types.js';
import type { Observation, EvidenceCue, DetectorContext } from '../index.js';
import { repeatedIdenticalOperationDetector } from './repeated-identical-operation.js';

/** Adapt a detector input into the detector context, capturing cues. */
function runDetector(diag: DetectorInput): {
  observations: Observation[];
  cues: EvidenceCue[];
} {
  const cues: EvidenceCue[] = [];
  const ctx: DetectorContext = {
    trajectory: diag.trajectory,
    ledger: diag.ledger,
    env: diag.env,
    cue: (cue) => cues.push(cue),
  };
  return { observations: repeatedIdenticalOperationDetector.evaluate(ctx), cues };
}

describe('repeated-identical-operation rule', () => {
  it('closes on six identical tool operations', () => {
    const events = Array.from({ length: 6 }, (_, i) =>
      toolCallStep(`call-${i}`, i, 'bash', { command: 'pytest tests' }),
    );
    const { observations } = runDetector(buildDetectorInput(makeFixtureTrajectory({ events })));
    expect(observations).toHaveLength(1);
    expect(observations[0]!.categoryKey).toBe('repetition-no-progress');
    expect(observations[0]!.title).toBe('Agent repeated the same bash operation without progress');
    expect(observations[0]!.summary).toBe(
      'The same bash operation was repeated 6 times without converging.',
    );
    expect(observations[0]!.recovered).toBe(false);
  });

  it('does not treat each repeat’s own successful result as recovery', () => {
    const events = Array.from({ length: 6 }, (_, i) => [
      toolCallStep(`call-${i}`, i * 2, 'bash', { command: 'make deploy' }),
      toolResult(i * 2 + 1, 'bash', 'deployed', 'deployed', `call-${i}`),
    ]).flat();
    const { observations } = runDetector(buildDetectorInput(makeFixtureTrajectory({ events })));
    expect(observations).toHaveLength(1);
    expect(observations[0]!.recovered).toBe(false);
  });

  it('recognizes a later success after the complete repeated cluster as recovery', () => {
    const events = Array.from({ length: 6 }, (_, i) => [
      toolCallStep(`call-${i}`, i * 2, 'bash', { command: 'make deploy' }),
      toolResult(i * 2 + 1, 'bash', 'deployed', 'deployed', `call-${i}`),
    ]).flat();
    events.push(toolResult(20, 'bash', 'deployed', 'deployed', 'call-recovery'));
    const { observations } = runDetector(buildDetectorInput(makeFixtureTrajectory({ events })));
    expect(observations).toHaveLength(1);
    expect(observations[0]!.recovered).toBe(true);
  });

  it('uses the lower repetition bar for navigation commands', () => {
    const events = Array.from({ length: 4 }, (_, i) =>
      toolCallStep(`nav-${i}`, i, 'environment_shell', { command: 'go north' }),
    );
    const { observations } = runDetector(buildDetectorInput(makeFixtureTrajectory({ events })));
    expect(observations).toHaveLength(1);
    expect(observations[0]!.summary).toContain('repeated 4 times');
  });

  it('does not collapse changing arguments into one loop', () => {
    const events = [
      toolCallStep('call-0', 0, 'reader', { page: 3 }),
      toolCallStep('call-1', 1, 'reader', { page: 47 }),
      toolCallStep('call-2', 2, 'reader', { page: 88 }),
    ];
    const { observations } = runDetector(buildDetectorInput(makeFixtureTrajectory({ events })));
    expect(observations).toHaveLength(0);
  });

  it('does not flag below-threshold repeats', () => {
    const events = Array.from({ length: 3 }, (_, i) =>
      toolCallStep(`call-${i}`, i, 'bash', { command: 'pytest tests' }),
    );
    const { observations } = runDetector(buildDetectorInput(makeFixtureTrajectory({ events })));
    expect(observations).toHaveLength(0);
  });

  it('anchors the loop on an internal representative turn, not a boundary repeat', () => {
    const events = Array.from({ length: 6 }, (_, i) =>
      toolCallStep(`call-${i}`, i, 'bash', { command: 'pytest tests' }),
    );
    const diag = buildDetectorInput(makeFixtureTrajectory({ events }));
    const { observations } = runDetector(diag);
    expect(observations).toHaveLength(1);

    const callNodes = diag.trajectory.events
      .filter((event) => event.kind === 'tool_call')
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
    expect(callNodes).toHaveLength(6);
    const anchorId = observations[0]!.anchor?.eventId ?? null;
    expect(anchorId).not.toBe(callNodes[0]!.eventId);
    expect(anchorId).not.toBe(callNodes[callNodes.length - 1]!.eventId);
  });
});
