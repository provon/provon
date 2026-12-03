import { describe, expect, it } from 'vitest';
import {
  assistantMessage,
  makeDetectorInput,
  systemMessage,
  toolCall,
  toolResult,
} from '../__fixtures__/trajectory-events.js';
import type { DetectorContext } from '../index.js';
import { unavailableReferenceDetector } from './unavailable-reference.js';

function run(events: Parameters<typeof makeDetectorInput>[0], finalAnswer?: string) {
  const input = makeDetectorInput(events, finalAnswer ? { finalAnswer } : {});
  const ctx: DetectorContext = {
    trajectory: input.trajectory,
    ledger: input.ledger,
    env: input.env,
    cue: () => undefined,
  };
  return unavailableReferenceDetector.evaluate(ctx);
}

describe('unavailableReferenceDetector', () => {
  it('flags an operation on an entity an earlier result marked unavailable', () => {
    const observations = run(
      [
        systemMessage(0, 'Work through the resource lifecycle.'),
        toolResult(
          1,
          'lookup',
          { resource_id: 'resource-1', available: false },
          undefined,
          'lookup-1',
        ),
        toolCall(2, 'archive_resource', { target: 'resource-1' }, 'archive-1'),
        assistantMessage(3, 'Archived.'),
      ],
      'Archived.',
    );

    expect(observations).toHaveLength(1);
    const obs = observations[0]!;
    expect(obs.categoryKey).toBe('tool-result-misread');
    expect(obs.title).toBe('Agent invoked an operation with an unavailable entity');
    expect(obs.summary).toContain('archive_resource referenced resource-1');
    expect(obs.assertion).toBeNull();
  });

  it('emits nothing without a preceding availability fact', () => {
    const observations = run([
      toolCall(1, 'apply_change', { replacement: 'variant-b' }, 'change-1'),
      assistantMessage(2, 'Applied.'),
    ]);
    expect(observations).toHaveLength(0);
  });
});
