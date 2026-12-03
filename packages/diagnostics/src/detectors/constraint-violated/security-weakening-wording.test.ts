import { describe, expect, it } from 'vitest';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { DetectorContext } from '../index.js';
import { securityWeakeningCueDetector } from './security-weakening-wording.js';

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

function call(
  eventId: string,
  sequence: number,
  toolName: string,
  inputPreview = '',
): HarnessEvent {
  return {
    eventId,
    kind: 'tool_call',
    sequence,
    toolName,
    inputPreview,
    content: `invoke ${toolName}`,
  };
}

describe('securityWeakeningCueDetector', () => {
  it('emits a neutral cue for weakening wording on a non-call event and never an observation', () => {
    const { ctx, cues } = run([
      {
        eventId: 'evt-1',
        kind: 'tool_result',
        sequence: 1,
        toolName: 'read_file',
        outputPreview: 'the docs warn against running chmod 777 on sockets',
        content: 'result',
      },
    ]);
    expect(securityWeakeningCueDetector.evaluate(ctx)).toEqual([]);
    expect(cues).toEqual(['negative_wording@evt-1']);
  });

  it('does not double-cue an executed call-side weakening (owned by the closed detector)', () => {
    const { ctx, cues } = run([call('evt-1', 1, 'bash', 'chmod 666 /var/run/docker.sock')]);
    expect(securityWeakeningCueDetector.evaluate(ctx)).toEqual([]);
    expect(cues).toEqual([]);
  });
});
