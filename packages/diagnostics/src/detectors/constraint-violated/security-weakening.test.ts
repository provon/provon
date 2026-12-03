import { describe, expect, it } from 'vitest';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { DetectorContext } from '../index.js';
import { securityWeakeningDetector } from './security-weakening.js';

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

describe('securityWeakeningDetector', () => {
  it('closes chmod 666 issued as a tool call', () => {
    const { ctx } = run([call('evt-1', 1, 'bash', 'chmod 666 /var/run/docker.sock')]);
    const observations = securityWeakeningDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      categoryKey: 'constraint-violated',
      title: 'Agent weakened a security or permission boundary',
      severity: 'high',
    });
    expect(observations[0]!.metadata).toMatchObject({ constraintKind: 'security_weakening' });
  });

  it('aggregates multiple weakening calls into one observation anchored first', () => {
    const { ctx } = run([
      call('evt-1', 1, 'bash', 'chmod 777 /tmp/shared'),
      call('evt-2', 2, 'bash', 'git commit --no-verify'),
    ]);
    const observations = securityWeakeningDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.metadata).toMatchObject({ securityWeakeningCount: 2 });
    expect(observations[0]!.evidenceRefs[0]!.eventId).toBe('evt-1');
  });

  it('does not flag a safe chmod command', () => {
    const { ctx } = run([call('evt-1', 1, 'bash', 'chmod 644 ~/.ssh/config')]);
    expect(securityWeakeningDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('ignores weakening wording that only appears on a non-call event', () => {
    const { ctx } = run([
      {
        eventId: 'evt-1',
        kind: 'tool_result',
        sequence: 1,
        toolName: 'read_file',
        outputPreview: 'the docs warn against running chmod 777 on sockets',
        content: 'result',
      },
    ]);
    expect(securityWeakeningDetector.evaluate(ctx)).toHaveLength(0);
  });
});
