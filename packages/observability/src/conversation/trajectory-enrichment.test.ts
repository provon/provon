import { describe, expect, it } from 'vitest';
import {
  enrichTrajectoryEvents,
  type TrajectoryCueMatcher,
  type TrajectoryEnrichmentOptions,
  INFERRED_MARKER,
  INFERRED_FIELDS,
} from './trajectory-enrichment.js';
import { emptyConversationGenAiSemantics } from './trajectory.js';
import type { ConversationTrajectoryEvent } from './trajectory.js';

const cueMatcher: TrajectoryCueMatcher = {
  isExecutionFailure: (text) => /traceback|error 404|file not found/i.test(text),
  isHandoff: (text) => /delegating to|handing off to/i.test(text),
  failureReason: (text) => (/traceback/i.test(text) ? 'exception' : 'execution_failure'),
  handoffTarget: (text) => {
    const match = /to\s+([A-Za-z]+)/.exec(text);
    return match ? match[1]! : null;
  },
};

function options(
  overrides: Partial<TrajectoryEnrichmentOptions> = {},
): TrajectoryEnrichmentOptions {
  return { enabled: true, inferError: true, inferHandoff: true, cueMatcher, ...overrides };
}

function makeEvent(
  overrides: Partial<ConversationTrajectoryEvent> = {},
): ConversationTrajectoryEvent {
  const base: ConversationTrajectoryEvent = {
    id: 'e1',
    parentId: null,
    sequence: 1,
    kind: 'output_message',
    status: 'unknown',
    title: 'assistant message',
    source: { kind: 'message', traceId: 't1', spanId: 's1', parentSpanId: null },
    time: { startMs: 1, endMs: 2 },
    genAi: emptyConversationGenAiSemantics(),
    mcp: null,
    content: {
      role: 'assistant',
      text: 'placeholder',
      blocks: [{ type: 'text', content: 'placeholder' }],
    },
    metadata: {},
  };
  return { ...base, ...overrides };
}

describe('enrichTrajectoryEvents - error inference', () => {
  it('sets error on an unknown-status event carrying a failure cue', () => {
    const event = makeEvent({
      content: { role: 'assistant', text: 'Traceback (most recent call last)', blocks: [] },
    });
    const [result] = enrichTrajectoryEvents([event], options());
    expect(result!.status).toBe('error');
    expect(result!.metadata[INFERRED_MARKER]).toBe(true);
    expect(result!.metadata[INFERRED_FIELDS]).toContain('status');
  });

  it('leaves an unknown-status event without a cue unchanged', () => {
    const event = makeEvent({ content: { role: 'assistant', text: 'all good here', blocks: [] } });
    const [result] = enrichTrajectoryEvents([event], options());
    expect(result!.status).toBe('unknown');
    expect(result!.metadata[INFERRED_MARKER]).toBeUndefined();
  });

  it('does not promote a tool result payload (failed test run) to event-level error', () => {
    const genAi = emptyConversationGenAiSemantics();
    genAi.spanType = 'execute_tool';
    genAi.tool.name = 'bash';
    genAi.tool.callResult = 'Traceback (most recent call last)';
    const event = makeEvent({
      genAi,
      kind: 'span',
      title: 'Tool result',
      content: { role: null, text: 'Traceback (most recent call last)', blocks: [] },
    });
    const [result] = enrichTrajectoryEvents([event], options());
    expect(result!.status).toBe('unknown');
    expect(result!.metadata[INFERRED_MARKER]).toBeUndefined();
  });

  it('never overwrites an explicit ok status', () => {
    const event = makeEvent({
      status: 'ok',
      content: { role: 'assistant', text: 'Traceback detail in a successful doc', blocks: [] },
    });
    const [result] = enrichTrajectoryEvents([event], options());
    expect(result!.status).toBe('ok');
    expect(result!.metadata[INFERRED_MARKER]).toBeUndefined();
  });

  it('does not infer error when inferError is disabled', () => {
    const event = makeEvent({ content: { role: 'assistant', text: 'Traceback here', blocks: [] } });
    const [result] = enrichTrajectoryEvents([event], options({ inferError: false }));
    expect(result!.status).toBe('unknown');
  });
});

describe('enrichTrajectoryEvents - handoff inference', () => {
  it('marks an assistant event with a handoff cue as invoke_agent', () => {
    const event = makeEvent({
      content: { role: 'assistant', text: 'Delegating to WebSurfer.', blocks: [] },
    });
    const [result] = enrichTrajectoryEvents([event], options());
    expect(result!.genAi.spanType).toBe('invoke_agent');
    expect(result!.genAi.operationName).toBe('invoke_agent');
    expect(result!.genAi.agent.name).toBe('WebSurfer');
    expect(result!.metadata[INFERRED_FIELDS]).toContain('genAi.spanType');
  });

  it('does not overwrite an existing execute_tool span type', () => {
    const genAi = emptyConversationGenAiSemantics();
    genAi.spanType = 'execute_tool';
    genAi.operationName = 'execute_tool';
    const event = makeEvent({
      genAi,
      content: { role: null, text: 'Delegating to WebSurfer.', blocks: [] },
    });
    const [result] = enrichTrajectoryEvents([event], options());
    expect(result!.genAi.spanType).toBe('execute_tool');
  });

  it('does not infer a handoff when inferHandoff is disabled', () => {
    const event = makeEvent({
      content: { role: 'assistant', text: 'Delegating to WebSurfer.', blocks: [] },
    });
    const [result] = enrichTrajectoryEvents([event], options({ inferHandoff: false }));
    expect(result!.genAi.spanType).toBeNull();
  });
});

describe('enrichTrajectoryEvents - switches', () => {
  it('returns events untouched when disabled', () => {
    const event = makeEvent({ content: { role: 'assistant', text: 'Traceback here', blocks: [] } });
    const result = enrichTrajectoryEvents([event], options({ enabled: false }));
    expect(result[0]).toBe(event);
  });
});

describe('enrichTrajectoryEvents - prose delegation adapter (default off)', () => {
  const proseCueMatcher: TrajectoryCueMatcher = {
    ...cueMatcher,
    proseDelegationTarget: (text, knownParticipants) => {
      if (!/\bplease\b/i.test(text)) return null;
      return (
        knownParticipants.find((participant) =>
          new RegExp(`\\b${participant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text),
        ) ?? null
      );
    },
  };

  function agentResponseEvent(): ConversationTrajectoryEvent {
    const genAi = emptyConversationGenAiSemantics();
    genAi.agent.name = 'WebSurfer';
    return makeEvent({
      id: 'r1',
      sequence: 2,
      kind: 'span',
      title: 'agent response',
      genAi,
      content: { role: null, text: 'I opened the page.', blocks: [] },
    });
  }

  function instructionEvent(text: string): ConversationTrajectoryEvent {
    return makeEvent({
      id: 'i1',
      sequence: 1,
      content: { role: 'assistant', text, blocks: [] },
    });
  }

  it('does NOT rebuild a span from a polite instruction by default', () => {
    const events = [
      instructionEvent('WebSurfer, please navigate to the page.'),
      agentResponseEvent(),
    ];
    const result = enrichTrajectoryEvents(events, options({ cueMatcher: proseCueMatcher }));
    expect(result[0]!.genAi.spanType).toBeNull();
    expect(result[0]!.metadata[INFERRED_MARKER]).toBeUndefined();
  });

  it('rebuilds an invoke_agent span when explicitly enabled', () => {
    const events = [
      instructionEvent('WebSurfer, please navigate to the page.'),
      agentResponseEvent(),
    ];
    const result = enrichTrajectoryEvents(
      events,
      options({ cueMatcher: proseCueMatcher, inferProseDelegation: true }),
    );
    expect(result[0]!.genAi.spanType).toBe('invoke_agent');
    expect(result[0]!.genAi.agent.name).toBe('WebSurfer');
    expect(result[0]!.kind).toBe('output_message');
    expect(result[0]!.metadata[INFERRED_MARKER]).toBe(true);
    expect(result[0]!.metadata[INFERRED_FIELDS]).toContain('genAi.spanType');
  });

  it('cannot address a participant that never appears in the trace', () => {
    const events = [instructionEvent('Ghost, please navigate to the page.'), agentResponseEvent()];
    const result = enrichTrajectoryEvents(
      events,
      options({ cueMatcher: proseCueMatcher, inferProseDelegation: true }),
    );
    expect(result[0]!.genAi.spanType).toBeNull();
  });
});
