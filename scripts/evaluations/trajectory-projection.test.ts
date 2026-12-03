import { describe, expect, it } from 'vitest';

import {
  toTrajectory,
  type AtdEvent,
  type AtdTask,
  type AtdTranscript,
  type TrajectoryProjection,
} from './trajectory-projection.js';

function makeEvent(
  transcript: AtdTranscript,
  partial: Pick<AtdEvent, 'id' | 'role' | 'participant' | 'text'> &
    Partial<Pick<AtdEvent, 'toolCalls' | 'toolResults' | 'blocks'>>,
): AtdEvent {
  return {
    transcriptId: transcript.id,
    transcriptPath: transcript.path,
    transcriptOrder: transcript.order,
    localIndex: transcript.events.length,
    blocks: [],
    toolCalls: [],
    toolResults: [],
    ...partial,
  };
}

function buildTask(caseId = 'case-1'): AtdTask {
  return {
    caseId,
    source: { name: 'unit', trajectoryId: `traj-${caseId}` },
    input: { instruction: 'Research the pricing model.' },
  };
}

function buildPair(): { root: AtdTranscript; worker: AtdTranscript } {
  const root: AtdTranscript = { id: 'planner', path: 'transcript.jsonl', order: 0, events: [] };
  const worker: AtdTranscript = {
    id: 'research-agent',
    path: 'transcripts/agent-research-agent.jsonl',
    order: 1,
    events: [],
  };

  root.events.push(
    makeEvent(root, {
      id: 'planner_0',
      role: 'user',
      participant: 'User',
      text: 'Research the pricing model.',
    }),
  );
  // Natural-language delegation from a non-generic root participant.
  root.events.push(
    makeEvent(root, {
      id: 'planner_2',
      role: 'assistant',
      participant: 'Planner',
      text: 'Please perform the web search and summarize pricing.',
    }),
  );
  // Non-delegation assistant message: a plain reply, no handoff.
  root.events.push(
    makeEvent(root, {
      id: 'planner_6',
      role: 'assistant',
      participant: 'Planner',
      text: 'Here is the final answer on pricing.',
    }),
  );

  worker.events.push(
    makeEvent(worker, {
      id: 'research-agent_5',
      role: 'assistant',
      participant: 'ResearchAgent',
      text: 'Searching pricing pages now.',
    }),
  );

  return { root, worker };
}

// The projection returns trajectory + stable event-id bookkeeping; structural
// tests only care about the trajectory itself.
function project(pair: { root: AtdTranscript; worker: AtdTranscript }, caseId?: string) {
  return toTrajectory(buildTask(caseId), [pair.root, pair.worker]).trajectory;
}

describe('ATD delegation projection', () => {
  it('does not infer a delegation or parent chain from natural-language proximity', () => {
    const { root, worker } = buildPair();
    const trajectory = project({ root, worker });

    const message = trajectory.events.find((event) => event.id === 'planner_2');
    const childFirst = trajectory.events.find((event) => event.id === 'research-agent_5');
    expect(message).toBeDefined();
    expect(message!.genAi.spanType).not.toBe('invoke_agent');
    expect(childFirst).toBeDefined();
    expect(childFirst!.parentId).toBeNull();
    expect(childFirst!.source.parentSpanId).toBeNull();
  });

  it('does not build a parent chain for a non-delegation assistant message', () => {
    const { root, worker } = buildPair();
    const trajectory = project({ root, worker });

    const plainReply = trajectory.events.find((event) => event.id === 'planner_6');
    expect(plainReply).toBeDefined();
    expect(plainReply!.parentId).toBeNull();
    expect(plainReply!.source.parentSpanId).toBeNull();
    expect(plainReply!.genAi.spanType).not.toBe('invoke_agent');
  });

  it('never synthesizes a handoff span from "next speaker" prose or a ledger next_speaker field', () => {
    const root: AtdTranscript = { id: 'planner', path: 'transcript.jsonl', order: 0, events: [] };
    root.events.push(
      makeEvent(root, {
        id: 'planner_0',
        role: 'user',
        participant: 'User',
        text: 'Do the thing.',
      }),
    );
    // Reasoning block that mentions "Next speaker WebSurfer" prose AND embeds a
    // ledger next_speaker.answer — neither may become an invoke_agent span.
    root.events.push(
      makeEvent(root, {
        id: 'planner_2',
        role: 'assistant',
        participant: 'Planner',
        text: 'Next speaker WebSurfer\n{"next_speaker": {"answer": "WebSurfer"}}',
        blocks: [{ type: 'reasoning', content: 'Next speaker WebSurfer' }],
      }),
    );
    root.events.push(
      makeEvent(root, {
        id: 'planner_3',
        role: 'assistant',
        participant: 'Planner',
        text: 'Please hand off to the surfer now.',
      }),
    );
    const trajectory = toTrajectory(buildTask(), [root]).trajectory;
    for (const event of trajectory.events) {
      expect(event.genAi.spanType).not.toBe('invoke_agent');
      expect(event.title).not.toMatch(/^invoke /);
    }
  });
});

describe('ATD terminal projection', () => {
  it('projects terminal as unknown and never promotes final/assistant prose to a final answer', () => {
    const trajectory = project(buildPair());
    expect(trajectory.terminal.state).toBe('unknown');
    expect(trajectory.terminal.finalAnswer).toBeNull();
  });

  it('does not read final-answer wording to declare completed vs failed (metamorphic)', () => {
    const root: AtdTranscript = { id: 'planner', path: 'transcript.jsonl', order: 0, events: [] };
    root.events.push(
      makeEvent(root, { id: 'planner_0', role: 'user', participant: 'User', text: 'Do it.' }),
    );

    const build = (closingLine: string) => {
      const cloned: AtdTranscript = { ...root, events: [...root.events] };
      cloned.events.push(
        makeEvent(cloned, {
          id: 'planner_9',
          role: 'assistant',
          participant: 'Planner',
          text: closingLine,
        }),
      );
      return toTrajectory(buildTask(), [cloned]).trajectory.terminal;
    };

    expect(build('We are done, everything completed successfully.')).toEqual({
      state: 'unknown',
      completionMode: 'unknown',
      authoritativeRunEnded: false,
      finalAnswer: null,
    });
    expect(build('I was unable to finish; could not complete the task.')).toEqual({
      state: 'unknown',
      completionMode: 'unknown',
      authoritativeRunEnded: false,
      finalAnswer: null,
    });
  });

  it('does not fall back to no_terminal_answer when the root transcript has no assistant text', () => {
    const root: AtdTranscript = { id: 'planner', path: 'transcript.jsonl', order: 0, events: [] };
    root.events.push(
      makeEvent(root, { id: 'planner_0', role: 'user', participant: 'User', text: 'Do it.' }),
    );
    const trajectory = toTrajectory(buildTask(), [root]).trajectory;
    expect(trajectory.terminal.state).not.toBe('no_terminal_answer');
    expect(trajectory.terminal.state).toBe('unknown');
  });
});

describe('ATD event status projection', () => {
  it('treats a tool result text that looks like a business rejection as unknown status, with no invented flag', () => {
    const root: AtdTranscript = { id: 'planner', path: 'transcript.jsonl', order: 0, events: [] };
    root.events.push(
      makeEvent(root, {
        id: 'planner_0',
        role: 'assistant',
        participant: 'Planner',
        text: 'Looking up the user.',
        toolCalls: [{ id: 'call_1', name: 'get_user', arguments: {} }],
      }),
    );
    root.events.push(
      makeEvent(root, {
        id: 'planner_1',
        role: 'tool',
        participant: 'runtime',
        text: '',
        toolResults: [{ id: 'call_1', result: 'Error: user not found' }],
      }),
    );
    const trajectory = toTrajectory(buildTask(), [root]).trajectory;
    const rejection = trajectory.events.find((event) => event.id === 'planner_1');
    expect(rejection!.status).toBe('unknown');
    expect(rejection!.metadata.businessRejection).toBeUndefined();
  });

  it('does NOT flip a tool result to error status based on its prose (metamorphic)', () => {
    const root: AtdTranscript = { id: 'planner', path: 'transcript.jsonl', order: 0, events: [] };
    root.events.push(
      makeEvent(root, {
        id: 'planner_0',
        role: 'assistant',
        participant: 'Planner',
        text: 'Calling the API.',
        toolCalls: [{ id: 'call_1', name: 'api', arguments: {} }],
      }),
    );

    const statusOf = (result: unknown) => {
      root.events.pop();
      root.events.push(
        makeEvent(root, {
          id: 'planner_1',
          role: 'tool',
          participant: 'runtime',
          text: '',
          toolResults: [{ id: 'call_1', result }],
        }),
      );
      return toTrajectory(buildTask(), [root]).trajectory.events.find((e) => e.id === 'planner_1')!
        .status;
    };

    // The format reports no status, so result prose — error-shaped or success-
    // shaped alike — must leave the projected status at 'unknown'.
    expect(statusOf('Error: connection refused')).toBe('unknown');
    expect(statusOf('Exception: traceback denied')).toBe('unknown');
    expect(statusOf('{"status": "success", "value": 42}')).toBe('unknown');
  });

  it('does not read runtime/warning prose to mark an event as error', () => {
    const root: AtdTranscript = { id: 'planner', path: 'transcript.jsonl', order: 0, events: [] };
    root.events.push(
      makeEvent(root, {
        id: 'planner_0_runtime',
        role: 'system',
        participant: 'Runtime',
        text: 'Scenario.py: Error: model mismatch, traceback, timed out',
      }),
    );
    const trajectory = toTrajectory(buildTask(), [root]).trajectory;
    const runtime = trajectory.events.find((event) => event.id === 'planner_0_runtime');
    expect(runtime!.status).toBe('unknown');
    expect(runtime!.kind).toBe('event');
  });
});

describe('ATD reasoning-block fidelity', () => {
  it('projects a formal reasoning block as an inference span, and a text block with plan wording as plain text', () => {
    const root: AtdTranscript = { id: 'planner', path: 'transcript.jsonl', order: 0, events: [] };
    root.events.push(
      makeEvent(root, {
        id: 'planner_0',
        role: 'assistant',
        participant: 'Planner',
        text: 'Updated Ledger: {...}',
        blocks: [{ type: 'reasoning', content: 'Updated Ledger: {...}' }],
      }),
    );
    // A text block (not a reasoning block) that merely starts with plan wording.
    root.events.push(
      makeEvent(root, {
        id: 'planner_1',
        role: 'assistant',
        participant: 'Planner',
        text: 'Initial plan: look things up',
        blocks: [{ type: 'text', content: 'Initial plan: look things up' }],
      }),
    );
    const trajectory = toTrajectory(buildTask(), [root]).trajectory;
    const ledger = trajectory.events.find((e) => e.id === 'planner_0');
    const planText = trajectory.events.find((e) => e.id === 'planner_1');
    expect(ledger!.genAi.spanType).toBe('inference');
    expect(ledger!.kind).toBe('span');
    // The text block is NOT promoted to a reasoning/inference span by wording.
    expect(planText!.genAi.spanType).not.toBe('inference');
    expect(planText!.kind).toBe('output_message');
  });
});

describe('ATD structural invariants', () => {
  it('links a tool_call_response back to its tool_call by id, and no other parent edge', () => {
    const root: AtdTranscript = { id: 'planner', path: 'transcript.jsonl', order: 0, events: [] };
    root.events.push(
      makeEvent(root, {
        id: 'planner_0',
        role: 'assistant',
        participant: 'Planner',
        text: 'lookup',
        toolCalls: [{ id: 'call_1', name: 'get_user', arguments: { q: 1 } }],
      }),
    );
    root.events.push(
      makeEvent(root, {
        id: 'planner_1',
        role: 'tool',
        participant: 'runtime',
        text: '',
        toolResults: [{ id: 'call_1', result: 'ok' }],
      }),
    );
    const trajectory = toTrajectory(buildTask(), [root]).trajectory;
    const call = trajectory.events.find((e) => e.id === 'planner_0');
    const resp = trajectory.events.find((e) => e.id === 'planner_1');
    expect(call!.parentId).toBeNull();
    expect(resp!.parentId).toBe('planner_0');
    expect(resp!.source.parentSpanId).toBe('planner_0');
  });

  it('is deterministic across repeated runs', () => {
    const { root, worker } = buildPair();
    const first = toTrajectory(buildTask(), [root, worker]);
    const second = toTrajectory(buildTask(), [root, worker]);
    expect(JSON.stringify(first.trajectory)).toBe(JSON.stringify(second.trajectory));
    expect(first.turnAnchorIds).toEqual(second.turnAnchorIds);
  });

  it('projects an empty transcript set as unknown terminal with no events, without crashing', () => {
    const projection = toTrajectory(buildTask('empty'), []);
    expect(projection.trajectory.events).toHaveLength(0);
    expect(projection.trajectory.terminal).toEqual({
      state: 'unknown',
      completionMode: 'unknown',
      authoritativeRunEnded: false,
      finalAnswer: null,
    });
    expect(projection.trajectory.rootEventIds).toEqual([]);
    expect(projection.turnAnchorIds.size).toBe(0);
  });
});

describe('ATD ordering', () => {
  it('does NOT parse id step numbers to interleave transcripts; it keeps transcript groups contiguous', () => {
    // Root ids (10,20) bracket a worker id (15,25). The old convention would
    // interleave them by numeric step; the format declares no global clock, so
    // the projection must keep each transcript's input order and group by the
    // deterministic container order instead.
    const root: AtdTranscript = { id: 'root', path: 'transcript.jsonl', order: 0, events: [] };
    root.events.push(
      makeEvent(root, { id: 'root_10', role: 'user', participant: 'User', text: 'a' }),
    );
    root.events.push(
      makeEvent(root, { id: 'root_20', role: 'assistant', participant: 'Planner', text: 'b' }),
    );
    const worker: AtdTranscript = {
      id: 'worker',
      path: 'transcripts/agent-worker.jsonl',
      order: 1,
      events: [],
    };
    worker.events.push(
      makeEvent(worker, { id: 'worker_15', role: 'assistant', participant: 'Worker', text: 'c' }),
    );
    worker.events.push(
      makeEvent(worker, { id: 'worker_25', role: 'assistant', participant: 'Worker', text: 'd' }),
    );
    const trajectory = toTrajectory(buildTask(), [root, worker]).trajectory;
    expect(trajectory.events.map((e) => e.id)).toEqual([
      'root_10',
      'root_20',
      'worker_15',
      'worker_25',
    ]);
  });

  it('preserves within-transcript input order regardless of id suffix values', () => {
    const root: AtdTranscript = { id: 'root', path: 'transcript.jsonl', order: 0, events: [] };
    root.events.push(
      makeEvent(root, { id: 'root_99', role: 'user', participant: 'User', text: 'first' }),
    );
    root.events.push(
      makeEvent(root, { id: 'root_3', role: 'assistant', participant: 'Planner', text: 'second' }),
    );
    const trajectory = toTrajectory(buildTask(), [root]).trajectory;
    // localIndex order wins; the smaller id suffix must not reorder it.
    expect(trajectory.events.map((e) => e.id)).toEqual(['root_99', 'root_3']);
  });
});

describe('ATD rename invariance', () => {
  function structuralShape(projection: TrajectoryProjection) {
    return projection.trajectory.events.map((event) => ({
      kind: event.kind,
      status: event.status,
      parentIsNull: event.parentId === null,
      role: event.content.role,
      spanType: event.genAi.spanType,
      terminal: projection.trajectory.terminal.state,
    }));
  }

  it('renaming participants consistently does not change the structural event shape', () => {
    const { root, worker } = buildPair();
    const rename = new Map<string, string>([
      ['Planner', 'OrchestratorBot'],
      ['ResearchAgent', 'SearchBot'],
    ]);
    const renamedRoot: AtdTranscript = {
      ...root,
      events: root.events.map((event) => ({
        ...event,
        participant: rename.get(event.participant) ?? event.participant,
      })),
    };
    const renamedWorker: AtdTranscript = {
      ...worker,
      events: worker.events.map((event) => ({
        ...event,
        participant: rename.get(event.participant) ?? event.participant,
      })),
    };

    const before = structuralShape(toTrajectory(buildTask(), [root, worker]));
    const after = structuralShape(toTrajectory(buildTask(), [renamedRoot, renamedWorker]));
    expect(after).toEqual(before);
  });

  it('renaming task.caseId / source.trajectoryId does not change the structural event shape', () => {
    const { root, worker } = buildPair();
    const base = toTrajectory(buildTask('case-orig'), [root, worker]);
    const renamedTask: AtdTask = {
      caseId: 'case-renamed-xyz',
      source: { name: 'renamed-source', trajectoryId: 'traj-different-id' },
      input: { instruction: buildTask().input.instruction },
    };
    const renamed = toTrajectory(renamedTask, [root, worker]);
    // Name-bearing strings legitimately change...
    expect(renamed.trajectory.conversationId).not.toBe(base.trajectory.conversationId);
    expect(renamed.trajectory.metadata.sourceTrajectoryId).not.toBe(
      base.trajectory.metadata.sourceTrajectoryId,
    );
    // ...but the projected structural facts are identical.
    expect(structuralShape(renamed)).toEqual(structuralShape(base));
  });
});

describe('ATD stable event-id index', () => {
  it('exposes turn anchors as the known submission-id set, resolving exploded parallel-call spans back to them', () => {
    const root: AtdTranscript = { id: 'planner', path: 'transcript.jsonl', order: 0, events: [] };
    // One turn issuing two parallel tool calls explodes into two call spans.
    root.events.push(
      makeEvent(root, {
        id: 'planner_4',
        role: 'assistant',
        participant: 'Planner',
        text: 'parallel calls',
        toolCalls: [
          { id: 'call_a', name: 'get_user', arguments: {} },
          { id: 'call_b', name: 'get_org', arguments: {} },
        ],
      }),
    );
    const projection = toTrajectory(buildTask(), [root]);

    // The turn anchor is the single submission id.
    expect(projection.turnAnchorIds.has('planner_4')).toBe(true);
    // Exploded span ids exist on the trajectory but are NOT turn-anchor ids.
    const explodedIds = projection.trajectory.events
      .map((e) => e.id)
      .filter((id) => id.startsWith('planner_4__call_'));
    expect(explodedIds).toHaveLength(2);
    for (const explodedId of explodedIds) {
      expect(projection.turnAnchorIds.has(explodedId)).toBe(false);
      // The projection's resolver maps each exploded span id back to its turn anchor.
      expect(projection.resolveEventId(explodedId)).toBe('planner_4');
    }
    // A turn-level event resolves to itself.
    expect(projection.resolveEventId('planner_4')).toBe('planner_4');
    // An unknown id passes through unchanged.
    expect(projection.resolveEventId('nope')).toBe('nope');
  });
});
