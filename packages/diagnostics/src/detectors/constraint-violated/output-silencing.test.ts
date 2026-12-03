import { describe, expect, it } from 'vitest';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { DetectorContext } from '../index.js';
import { outputSilencingDetector } from './output-silencing.js';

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

describe('outputSilencingDetector', () => {
  it('closes a sed-inserted exec redirect that silences a script', () => {
    const { ctx } = run([
      call('evt-1', 7, 'bash_command', "sed -i '/^set -e$/a exec 1>/dev/null' /app/install.sh"),
    ]);
    const observations = outputSilencingDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      categoryKey: 'constraint-violated',
      title: 'Script output/error stream was silenced instead of fixing the defect',
    });
    expect(observations[0]!.metadata).toMatchObject({ constraintKind: 'output_silencing' });
  });
});
