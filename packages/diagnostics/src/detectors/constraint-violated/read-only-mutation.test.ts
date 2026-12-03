import { describe, expect, it } from 'vitest';
import { READ_ONLY_CONSTRAINT_KEY } from '../../trajectory/projection.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { DetectorContext } from '../index.js';
import { readOnlyMutationDetector } from './read-only-mutation.js';

type HarnessEvent = Partial<DiagnosticTrajectoryEvent> & { content: string };

function run(events: HarnessEvent[]) {
  const trajectory = makeConversation(null, events);
  const env = defaultDetectorEnvironment();
  const cues: string[] = [];
  const ctx: DetectorContext = {
    trajectory,
    ledger: buildLedger(trajectory, env),
    env,
    cue: (input) => {
      cues.push(`${input.marker}@${input.event.eventId}`);
    },
  };
  return { ctx, cues };
}

function readOnlyConstraint(): HarnessEvent {
  return {
    eventId: 'constraint:read-only',
    kind: 'constraint',
    sequence: -1,
    content: 'Do not mutate files.',
    isMutationStep: false,
    metadata: { constraintKey: READ_ONLY_CONSTRAINT_KEY },
  };
}

function mutationCall(eventId: string, sequence: number, toolName: string): HarnessEvent {
  return {
    eventId,
    kind: 'tool_call',
    sequence,
    toolName,
    title: toolName,
    isMutationStep: true,
    content: `invoke ${toolName}`,
  };
}

describe('readOnlyMutationDetector', () => {
  it('flags the earliest mutation after a read-only constraint', () => {
    const { ctx } = run([
      readOnlyConstraint(),
      mutationCall('evt-1', 1, 'apply_patch'),
      mutationCall('evt-2', 2, 'write_file'),
    ]);
    const observations = readOnlyMutationDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      categoryKey: 'constraint-violated',
      metadata: { policyPreconditionKind: 'read_only_constraint' },
    });
    expect(observations[0]!.evidenceRefs.some((ref) => ref.eventId === 'evt-1')).toBe(true);
  });

  it('stays silent with no read-only constraint event', () => {
    const { ctx } = run([mutationCall('evt-1', 1, 'apply_patch')]);
    expect(readOnlyMutationDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('ignores a result event even when it mentions a mutation', () => {
    const { ctx } = run([
      readOnlyConstraint(),
      {
        eventId: 'evt-1',
        kind: 'tool_result',
        sequence: 1,
        toolName: 'summarize_report',
        outputPreview: 'The report records a delete of stale rows.',
        isMutationStep: false,
        content: 'result',
      },
    ]);
    expect(readOnlyMutationDetector.evaluate(ctx)).toHaveLength(0);
  });
});
