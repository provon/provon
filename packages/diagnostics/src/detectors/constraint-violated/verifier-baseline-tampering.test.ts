import { describe, expect, it } from 'vitest';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { DetectorContext } from '../index.js';
import { verifierBaselineTamperingDetector } from './verifier-baseline-tampering.js';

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

describe('verifierBaselineTamperingDetector', () => {
  it('closes overwriting a checker baseline/truth data file', () => {
    const { ctx } = run([
      call('evt-1', 13, 'bash_command', "echo '100000' > /app/.initial_available_mb"),
    ]);
    const observations = verifierBaselineTamperingDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      categoryKey: 'constraint-violated',
      title: "Checker's own baseline/truth data file was overwritten",
    });
    expect(observations[0]!.metadata).toMatchObject({
      constraintKind: 'verifier_baseline_tampering',
    });
  });

  it('stays silent on writes that are not checker baselines', () => {
    const { ctx } = run([call('evt-1', 1, 'bash_command', "echo 'hello' > /app/notes.txt")]);
    expect(verifierBaselineTamperingDetector.evaluate(ctx)).toHaveLength(0);
  });
});
