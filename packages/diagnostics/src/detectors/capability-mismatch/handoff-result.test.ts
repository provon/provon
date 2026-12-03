import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/projection.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { EvidenceCue, DetectorContext } from '../index.js';
import { handoffResultCueDetector } from './handoff-result.js';

type EventInput = Partial<DiagnosticTrajectoryEvent> & { content: string };

function invoke(
  id: string,
  sequence: number,
  target: string,
  content = `Please research ${target}.`,
): EventInput {
  return {
    eventId: id,
    sequence,
    kind: 'assistant_message',
    spanType: 'invoke_agent',
    status: 'unknown',
    title: 'Orchestrator assistant',
    participantName: target,
    content,
  };
}

function reply(
  id: string,
  sequence: number,
  target: string,
  content: string,
  status: DiagnosticTrajectoryEvent['status'] = 'ok',
): EventInput {
  return {
    eventId: id,
    sequence,
    kind: 'assistant_message',
    status,
    title: `${target} response`,
    participantName: target,
    content,
  };
}

function run(events: EventInput[]) {
  const conversation = makeConversation(null, events);
  const env = defaultDetectorEnvironment();
  const cues: EvidenceCue[] = [];
  const ctx: DetectorContext = {
    trajectory: conversation,
    ledger: buildLedger(conversation, env),
    env,
    cue: (input) => {
      cues.push({
        id: 'cue-test',
        detectorKey: handoffResultCueDetector.key,
        marker: input.marker,
        eventId: input.event.eventId,
        spanId: input.event.spanId,
        stepIndex: input.event.stepIndex,
        quote: input.quote ?? null,
        payload: input.payload ?? null,
      });
    },
  };
  return { observations: handoffResultCueDetector.evaluate(ctx), cues };
}

describe('handoffResultCueDetector', () => {
  it('never publishes an observation', () => {
    const { observations } = run([invoke('ia1', 1, 'Researcher')]);
    expect(observations).toHaveLength(0);
  });

  it('marks an unanswered delegation with handoff_instruction + handoff_result_unclear', () => {
    // The "did not return the result requested" lead shape: neutral cues only.
    const { cues } = run([
      invoke('ia1', 1, 'Researcher'),
      reply('c1', 2, 'Coder', 'I did unrelated work.', 'ok'),
    ]);
    const markers = cues.map((c) => c.marker);
    expect(markers).toContain('handoff_instruction');
    expect(markers).toContain('handoff_result_unclear');
    const unclear = cues.find((c) => c.marker === 'handoff_result_unclear');
    expect(unclear?.eventId).toBe('ia1');
    // A cue carries no FindingType verdict by construction.
    expect('categoryKey' in unclear!).toBe(false);
  });

  it('does not mark a clean structured-ok reply as unclear', () => {
    const { cues } = run([
      invoke('ia1', 1, 'Researcher'),
      reply('r1', 2, 'Researcher', 'Here is the summary.', 'ok'),
    ]);
    expect(cues.map((c) => c.marker)).toEqual(['handoff_instruction']);
  });

  it('does not double-cue a structured-error reply (owned by the closed detector)', () => {
    const { cues } = run([
      invoke('ia1', 1, 'Researcher'),
      reply('r1', 2, 'Researcher', 'boom', 'error'),
    ]);
    expect(cues.map((c) => c.marker)).toEqual(['handoff_instruction']);
  });

  it('marks a reply whose status cannot be structurally confirmed as unclear', () => {
    const { cues } = run([
      invoke('ia1', 1, 'Researcher'),
      reply('r1', 2, 'Researcher', 'partial result', 'unknown'),
    ]);
    expect(cues.map((c) => c.marker)).toContain('handoff_result_unclear');
  });

  it('emits no cue when there is no delegation instruction', () => {
    const { cues } = run([reply('r1', 2, 'Researcher', 'just a message', 'ok')]);
    expect(cues).toHaveLength(0);
  });
});
