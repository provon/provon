import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/projection.js';
import { buildLedger } from '../../facts/ledger.js';
import { runDetectors, type DetectorContext } from '../index.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import { delegatedResponseFailedDetector } from './delegated-response-failed.js';

type EventInput = Partial<DiagnosticTrajectoryEvent> & { content: string };

function ctxFor(events: EventInput[], env = defaultDetectorEnvironment()) {
  const conversation = makeConversation(null, events);
  const ctx: DetectorContext = {
    trajectory: conversation,
    ledger: buildLedger(conversation, env),
    env,
    cue: () => undefined,
  };
  return { conversation, ctx };
}

function refOf(id: string, sequence: number) {
  return [
    {
      eventId: id,
      traceId: 'trace-test',
      spanId: `span-${id}`,
      stepIndex: sequence,
      source: 'span' as const,
    },
  ];
}

function invoke(
  id: string,
  sequence: number,
  target: string,
  content = `Please do the research for ${target}.`,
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
    evidenceRefs: refOf(id, sequence),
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
    evidenceRefs: refOf(id, sequence),
  };
}

describe('delegatedResponseFailedDetector (mechanical closure)', () => {
  it('does not attribute the root agent’s own tool failures to a subagent', () => {
    const root: EventInput = {
      eventId: 'root-agent',
      sequence: 1,
      kind: 'invoke_agent',
      spanType: 'invoke_agent',
      status: 'ok',
      parentSpanId: null,
      title: 'DeepSeek Harness turn',
      participantName: 'DeepSeek Harness',
      content: 'Deploy the service',
      metadata: { completionMode: 'either' },
      evidenceRefs: refOf('root-agent', 1),
    };
    const failures: EventInput[] = [2, 3, 4].map((sequence) => ({
      eventId: `root-tool-${sequence}`,
      sequence,
      kind: 'tool_result',
      status: 'error',
      parentSpanId: 'span-root-agent',
      toolName: 'Bash',
      title: 'Bash',
      content: 'Permission denied',
      evidenceRefs: refOf(`root-tool-${sequence}`, sequence),
    }));

    const { ctx } = ctxFor([root, ...failures]);

    expect(delegatedResponseFailedDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('closes a delegation whose subagent reply carries a structured error status', () => {
    const { ctx } = ctxFor([
      invoke('orchestrator_7', 6, 'WebSurfer'),
      reply('websurfer_5', 8, 'WebSurfer', 'I could not load the page.', 'error'),
    ]);

    const observations = delegatedResponseFailedDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    const obs = observations[0]!;
    expect(obs.categoryKey).toBe('capability-mismatch');
    expect(obs.title).toBe('Handoff to a subagent returned a failed response');
    expect(obs.summary).toBe('The delegated subagent responded with an explicit failure.');
    expect(obs.observedParticipant).toBe('WebSurfer');
    expect(obs.recovered).toBe(false);
    expect(obs.metadata).toMatchObject({ handoffState: 'response_failed' });
    // The closed chain anchors on the delegation instruction (not the reply).
    expect(obs.anchor?.eventId).toBe('orchestrator_7');
    expect(obs.evidenceRefs.map((r) => r.eventId)).toEqual(
      expect.arrayContaining(['orchestrator_7', 'websurfer_5']),
    );
    // Mining layer carries no scoring / repair baggage.
    expect((obs as unknown as Record<string, unknown>).remediationHint).toBeUndefined();
    expect((obs as unknown as Record<string, unknown>).score).toBeUndefined();
    expect((obs as unknown as Record<string, unknown>).confidence).toBeUndefined();
  });

  it('stays silent when the subagent reply is structured ok', () => {
    const { ctx } = ctxFor([
      invoke('orchestrator_7', 6, 'WebSurfer'),
      reply('websurfer_5', 8, 'WebSurfer', 'Here are the languages I found.', 'ok'),
    ]);
    expect(delegatedResponseFailedDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('does NOT close on a reply that merely self-reports failure in prose (status ok)', () => {
    // The old lexical detector published this as a lead; the new rule path
    // must not — prose self-reporting is review territory (a cue).
    const { ctx } = ctxFor([
      invoke('orchestrator_7', 6, 'WebSurfer'),
      reply('websurfer_5', 8, 'WebSurfer', 'I failed to complete this task, sorry.', 'ok'),
    ]);
    expect(delegatedResponseFailedDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('stays silent when the delegated subagent never produced a captured reply', () => {
    const { ctx } = ctxFor([
      invoke('orchestrator_7', 6, 'WebSurfer'),
      reply('coder_2', 9, 'Coder', 'I applied an unrelated change.', 'ok'),
    ]);
    expect(delegatedResponseFailedDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('keeps different delegation targets separate', () => {
    const { ctx } = ctxFor([
      invoke('ia1', 1, 'Researcher'),
      reply('r1', 2, 'Researcher', 'boom', 'error'),
      invoke('ia2', 3, 'Coder'),
      reply('r2', 4, 'Coder', 'boom', 'error'),
    ]);
    const observations = delegatedResponseFailedDetector.evaluate(ctx);
    expect(new Set(observations.map((o) => o.observedParticipant))).toEqual(
      new Set(['Researcher', 'Coder']),
    );
  });

  it('marks the failure recovered when a later structurally-ok run of the same work exists', () => {
    const { ctx } = ctxFor([
      invoke('orchestrator_7', 6, 'WebSurfer'),
      reply('websurfer_5', 8, 'WebSurfer', 'I could not load the page.', 'error'),
      {
        eventId: 'websurfer_retry',
        sequence: 10,
        kind: 'tool_result',
        status: 'ok',
        title: 'WebSurfer response',
        content: 'loaded the page successfully',
      },
    ]);
    const observations = delegatedResponseFailedDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.recovered).toBe(true);
  });

  it('does not credit an unknown-status follow-up as recovery', () => {
    const { ctx } = ctxFor([
      invoke('orchestrator_7', 6, 'WebSurfer'),
      reply('websurfer_5', 8, 'WebSurfer', 'I could not load the page.', 'error'),
      reply('websurfer_9', 9, 'WebSurfer', 'still working on it', 'unknown'),
    ]);
    const observations = delegatedResponseFailedDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.recovered).toBe(false);
  });
});

describe('delegatedResponseFailedDetector through the objective gates', () => {
  it('publishes the closed failure and withholds a recovered one', () => {
    const conversation = makeConversation(null, [
      invoke('orchestrator_7', 6, 'WebSurfer'),
      reply('websurfer_5', 8, 'WebSurfer', 'I could not load the page.', 'error'),
    ]);
    const env = defaultDetectorEnvironment();
    const result = runDetectors(
      [delegatedResponseFailedDetector],
      conversation,
      buildLedger(conversation, env),
      env,
    );
    const pub = result.published.filter((o) => o.categoryKey === 'capability-mismatch');
    expect(pub).toHaveLength(1);
    expect(pub[0]!.anchor?.eventId).toBe('orchestrator_7');
  });

  it('withholds the observation when the failure was later recovered', () => {
    const conversation = makeConversation(null, [
      invoke('orchestrator_7', 6, 'WebSurfer'),
      reply('websurfer_5', 8, 'WebSurfer', 'I could not load the page.', 'error'),
      {
        eventId: 'websurfer_retry',
        sequence: 10,
        kind: 'tool_result',
        status: 'ok',
        title: 'WebSurfer response',
        content: 'loaded the page successfully',
      },
    ]);
    const env = defaultDetectorEnvironment();
    const result = runDetectors(
      [delegatedResponseFailedDetector],
      conversation,
      buildLedger(conversation, env),
      env,
    );
    expect(result.published.filter((o) => o.categoryKey === 'capability-mismatch')).toHaveLength(0);
    expect(result.withheld.find((o) => o.categoryKey === 'capability-mismatch')?.gateReason).toBe(
      'recovered',
    );
  });
});
