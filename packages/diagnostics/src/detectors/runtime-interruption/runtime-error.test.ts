import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import { buildLedger } from '../../facts/ledger.js';
import { runDetectors, type DetectorContext } from '../index.js';
import { defaultDetectorEnvironment, createDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import { runtimeErrorDetector } from './runtime-error.js';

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

function errorStep(overrides: EventInput): EventInput {
  return { kind: 'tool_result', status: 'error', ...overrides };
}

describe('runtimeErrorDetector.evaluate (mechanical closure)', () => {
  it('closes an operational exception step', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: 'run command',
        toolName: 'exec_command',
        content: 'Traceback (most recent call last): ValueError: boom',
      }),
    ]);
    const observations = runtimeErrorDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    const obs = observations[0]!;
    expect(obs.categoryKey).toBe('runtime-interruption');
    expect(obs.stage).toBe('runtime');
    expect(obs.recovered).toBe(false);
    expect(obs.title).toBe('Runtime error in exec_command');
    expect(obs.metadata).toMatchObject({ errorClass: 'exception', runtimeErrorCount: 1 });
    // detection layer carries no scoring / repair baggage.
    expect((obs as unknown as Record<string, unknown>).remediationHint).toBeUndefined();
    expect((obs as unknown as Record<string, unknown>).score).toBeUndefined();
    expect((obs as unknown as Record<string, unknown>).confidence).toBeUndefined();
  });

  it('stays silent on successful steps', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        status: 'ok',
        title: 'run command',
        toolName: 'exec_command',
        content: 'ok',
      }),
    ]);
    expect(runtimeErrorDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('marks an error recovered by a later same-tool success (closed, not dropped)', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: 'api',
        toolName: 'api_call',
        content: 'timeout connecting to upstream',
      }),
      {
        eventId: 'event-1',
        sequence: 1,
        kind: 'tool_result',
        status: 'ok',
        title: 'api',
        toolName: 'api_call',
        content: 'request completed successfully',
      },
    ]);
    const observations = runtimeErrorDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.recovered).toBe(true);
  });

  it('recognises a same-tool retry recovery for a CJK-named tool', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: '搜索天气',
        toolName: '搜索天气',
        content: 'Timeout contacting weather service',
      }),
      {
        eventId: 'event-1',
        sequence: 1,
        kind: 'tool_result',
        status: 'ok',
        title: '搜索天气',
        toolName: '搜索天气',
        content: 'found weather results',
      },
    ]);
    const observations = runtimeErrorDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.recovered).toBe(true);
  });

  it('recognises a same-tool retry recovery for a Hangul-named tool', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: '날씨 검색',
        toolName: '날씨 검색',
        content: 'Timeout contacting weather service',
      }),
      {
        eventId: 'event-1',
        sequence: 1,
        kind: 'tool_result',
        status: 'ok',
        title: '날씨 검색',
        toolName: '날씨 검색',
        content: 'found weather results',
      },
    ]);
    const observations = runtimeErrorDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.recovered).toBe(true);
  });

  it('does not treat an unrelated-tool success as recovery', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: '搜索天气',
        toolName: '搜索天气',
        content: 'Traceback (most recent call last): ValueError: boom',
      }),
      {
        eventId: 'event-1',
        sequence: 1,
        kind: 'tool_result',
        status: 'ok',
        title: 'send_email',
        toolName: 'send_email',
        content: 'mail sent successfully',
      },
    ]);
    const observations = runtimeErrorDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.recovered).toBe(false);
  });

  it('escalates to critical when a group reaches the error-count threshold', () => {
    const { ctx } = ctxFor(
      [0, 1, 2].map((i) =>
        errorStep({
          eventId: `event-${i}`,
          sequence: i,
          title: 'call api',
          toolName: 'api',
          content: 'timeout',
        }),
      ),
    );
    const observations = runtimeErrorDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.severity).toBe('critical');
    expect(observations[0]!.metadata).toMatchObject({ runtimeErrorCount: 3 });
  });

  it('does not close an eligibility business rejection by default', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: 'checkout',
        toolName: 'checkout',
        content: 'request rejected: customer is not eligible for this promotion',
      }),
    ]);
    expect(runtimeErrorDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('does not close a precondition failure by default', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: 'delete',
        toolName: 'delete_record',
        content: 'precondition failed: record is locked',
      }),
    ]);
    expect(runtimeErrorDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('does not close a legitimate empty result by default', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: 'search',
        toolName: 'search',
        content: '0 results found for the query',
      }),
    ]);
    expect(runtimeErrorDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('does not classify a benign warning rendered on an ok step', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        status: 'ok',
        title: 'model call',
        toolName: 'model',
        content: 'UserWarning: deprecated model argument',
      }),
    ]);
    expect(runtimeErrorDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('closes a resource_exhausted budget marker even on a non-error node', () => {
    const { ctx } = ctxFor([
      {
        eventId: 'event-0',
        sequence: 0,
        kind: 'reasoning',
        status: 'unknown',
        title: 'orchestrator',
        content: 'Max rounds (30) reached',
      },
    ]);
    const observations = runtimeErrorDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.title).toBe('Agent stopped after exhausting its step/round budget');
    expect(observations[0]!.metadata).toMatchObject({ errorClass: 'resource_exhausted' });
  });

  it('does not close a successful completion marker on an ok step', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        status: 'ok',
        title: 'finalize',
        toolName: 'finalize',
        content: 'Final answer rendered: here is the summary',
      }),
    ]);
    expect(runtimeErrorDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('does not close an unclassified error by default', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: 'plugin call',
        toolName: 'custom_plugin',
        content: 'something odd happened inside the plugin harness',
      }),
    ]);
    expect(runtimeErrorDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('closes an unclassified error when emitUnclassified is enabled', () => {
    const env = createDetectorEnvironment({
      settings: { runtimeError: { emitUnclassified: true } },
    });
    const { ctx } = ctxFor(
      [
        errorStep({
          eventId: 'event-0',
          sequence: 0,
          title: 'plugin call',
          toolName: 'custom_plugin',
          content: 'something odd happened inside the plugin harness',
        }),
      ],
      env,
    );
    const observations = runtimeErrorDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.metadata).toMatchObject({ errorClass: 'unclassified' });
  });

  it('does not surface a bare "Error: <entity> not found" as an operational exception', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: 'get customer',
        toolName: 'customer_api',
        content: 'Error: user not found',
      }),
    ]);
    expect(runtimeErrorDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('keeps guardrail wording out of runtime-interruption even alongside an operational cue', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: 'moderation',
        toolName: 'llm_call',
        content: 'blocked by content policy after the request timed out',
      }),
    ]);
    expect(runtimeErrorDetector.evaluate(ctx)).toHaveLength(0);
  });

  it('prefers the operational mechanism when business wording also matches', () => {
    const { ctx } = ctxFor([
      errorStep({
        eventId: 'event-0',
        sequence: 0,
        title: 'api',
        toolName: 'api_call',
        content: 'Unable to complete request: connection refused',
      }),
    ]);
    const observations = runtimeErrorDetector.evaluate(ctx);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.metadata).toMatchObject({ errorClass: 'network_failure' });
  });
});

describe('runtimeErrorDetector through the objective gates', () => {
  it('publishes a budget marker that IS the terminal tail event on a no-answer run', () => {
    const conversation = makeConversation(null, [
      {
        eventId: 'orchestrator_17',
        sequence: 14,
        kind: 'assistant_message',
        status: 'error',
        title: 'Orchestrator assistant',
        content: 'Max time (1500s) reached.',
        evidenceRefs: [
          {
            eventId: 'orchestrator_17',
            traceId: 'trace-test',
            spanId: 'span-17',
            stepIndex: 14,
            source: 'span',
          },
        ],
      },
    ]);
    const env = defaultDetectorEnvironment();
    const result = runDetectors(
      [runtimeErrorDetector],
      conversation,
      buildLedger(conversation, env),
      env,
    );
    const pub = result.published.filter((obs) => obs.categoryKey === 'runtime-interruption');
    expect(pub).toHaveLength(1);
    expect(pub[0]!.anchor?.eventId).toBe('orchestrator_17');
    expect(pub[0]!.title).toBe('Agent stopped after exhausting its step/round budget');
  });

  it('withholds a mid-run exception that never reaches the terminal state', () => {
    // The error closes mechanically, but a completed run whose final answer is
    // elsewhere means this early transient had no terminal impact -> withheld.
    const conversation = makeConversation('Done.', [
      errorStep({
        title: 'run command',
        toolName: 'exec_command',
        content: 'Traceback (most recent python): ValueError: boom',
      }),
    ]);
    const env = defaultDetectorEnvironment();
    const result = runDetectors(
      [runtimeErrorDetector],
      conversation,
      buildLedger(conversation, env),
      env,
    );
    expect(result.published.filter((o) => o.categoryKey === 'runtime-interruption')).toHaveLength(
      0,
    );
    expect(
      result.withheld.filter((o) => o.categoryKey === 'runtime-interruption')[0]!.gateReason,
    ).toBe('no_terminal_impact');
  });

  it('withholds an error that was recovered later, even on a no-answer run', () => {
    const conversation = makeConversation(null, [
      errorStep({ title: 'api', toolName: 'api_call', content: 'timeout connecting to upstream' }),
      {
        kind: 'tool_result',
        status: 'ok',
        title: 'api',
        toolName: 'api_call',
        content: 'request completed successfully',
      },
    ]);
    const env = defaultDetectorEnvironment();
    const result = runDetectors(
      [runtimeErrorDetector],
      conversation,
      buildLedger(conversation, env),
      env,
    );
    expect(result.published.filter((o) => o.categoryKey === 'runtime-interruption')).toHaveLength(
      0,
    );
    expect(
      result.withheld.filter((o) => o.categoryKey === 'runtime-interruption')[0]!.gateReason,
    ).toBe('recovered');
  });
});
