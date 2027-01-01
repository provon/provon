import { describe, expect, it } from 'vitest';
import type { AgentTaskRun, AgentTaskMessage, AgentTaskMessageKind } from '@provon/tasks/tasks';
import {
  buildTaskTimeline,
  buildTaskTranscript,
  visibleTranscriptItems,
  type TaskToolItem,
} from './task-transcript';

function run(overrides: Partial<AgentTaskRun> = {}): AgentTaskRun {
  return {
    id: 'atrn_1',
    project_id: 'proj_1',
    task_id: 'attk_1',
    runner_id: 'atrt_1',
    agent: 'deepseek-harness',
    model: 'default',
    reasoning_effort: null,
    prompt: 'Fix the failing test',
    resume_agent_session_id: null,
    status: 'completed',
    attempts: 1,
    max_attempts: 3,
    lease_expires_at: null,
    cancel_requested_at: null,
    dispatched_at: 1_000,
    started_at: 2_000,
    completed_at: 15_000,
    failure_reason: null,
    result: null,
    created_at: 1_000,
    updated_at: 15_000,
    ...overrides,
  };
}

function message(
  seq: number,
  kind: AgentTaskMessageKind,
  payload: Record<string, unknown>,
  runId = 'atrn_1',
): AgentTaskMessage {
  return {
    id: `atms_${runId}_${seq}`,
    task_id: 'attk_1',
    run_id: runId,
    seq,
    kind,
    payload,
    created_at: 2_000 + seq * 100,
  };
}

describe('task transcript assembly', () => {
  it('pairs calls and results by call id and renders a terminal card', () => {
    const transcript = buildTaskTranscript(run(), [
      message(1, 'session', { cwd: '/tmp/workspaces/atrn_1' }),
      message(2, 'thinking', { text: 'Checking the suite' }),
      message(3, 'tool_call', {
        call_id: 'call_1',
        name: 'bash',
        input: { command: 'pnpm test', description: 'Run tests' },
      }),
      message(4, 'tool_result', {
        call_id: 'call_1',
        status: 'completed',
        content: 'failed\n[exit code: 1]',
      }),
      message(5, 'text', { text: 'Tests still fail' }),
    ]);
    expect(transcript.cwd).toBe('/tmp/workspaces/atrn_1');
    expect(transcript.items.map((item) => item.kind)).toEqual(['reasoning', 'tool', 'text']);
    const tool = transcript.items[1] as TaskToolItem;
    expect(tool.state).toBe('ok');
    expect(tool.title).toBe('Bash');
    expect(tool.summary).toBe('Run tests');
    expect(tool.exitLabel).toBe('exit code 1');
    expect(tool.card).toMatchObject({ kind: 'terminal', exitCode: 1, output: 'failed' });
    expect(transcript.finalText).toBe('Tests still fail');
    expect(transcript.durationMs).toBe(13_000);
  });

  it('folds a completed run behind its completion header while keeping replies', () => {
    const transcript = buildTaskTranscript(run(), [
      message(1, 'thinking', { text: 'Think' }),
      message(2, 'tool_call', { call_id: 'c1', name: 'bash', input: { command: 'ls' } }),
      message(3, 'tool_result', { call_id: 'c1', status: 'completed', content: 'a\n' }),
      message(4, 'text', { text: 'Done' }),
      message(5, 'result', { text: 'Done' }),
    ]);
    expect(transcript.items.map((item) => item.kind)).toEqual(['reasoning', 'tool', 'text']);
    expect(visibleTranscriptItems(transcript, { folded: true }).map((item) => item.kind)).toEqual([
      'text',
    ]);
    expect(visibleTranscriptItems(transcript, { folded: false }).map((item) => item.kind)).toEqual([
      'reasoning',
      'tool',
      'text',
    ]);
  });

  it('marks unresolved calls as running or stopped with the run status', () => {
    const running = buildTaskTranscript(run({ status: 'running', completed_at: null }), [
      message(1, 'tool_call', { call_id: 'c1', name: 'bash', input: { command: 'sleep 1' } }),
    ]);
    expect((running.items[0] as TaskToolItem).state).toBe('running');

    const completed = buildTaskTranscript(run(), [
      message(1, 'tool_call', { call_id: 'c1', name: 'bash', input: { command: 'sleep 1' } }),
    ]);
    expect((completed.items[0] as TaskToolItem).state).toBe('stopped');
  });

  it('renders an empty transcript before the first run exists', () => {
    const transcript = buildTaskTranscript(null, []);
    expect(transcript.items).toEqual([]);
    expect(transcript.finalText).toBe('');
    expect(transcript.changes).toBeNull();
  });

  it('pairs legacy call/result payloads without matching call ids and keeps orphan results', () => {
    const transcript = buildTaskTranscript(run(), [
      message(1, 'tool_call', { name: 'Read', input: { file_path: 'a.ts' } }),
      message(2, 'tool_result', { tool_use_id: 'legacy-1', content: 'content', is_error: false }),
      message(3, 'tool_result', { tool_name: 'bash', content: 'orphan', status: 'completed' }),
    ]);
    const items = transcript.items.filter((item): item is TaskToolItem => item.kind === 'tool');
    expect(items).toHaveLength(2);
    expect(items[0]?.name).toBe('Read');
    expect(items[0]?.output?.content).toBe('content');
    expect(items[1]?.output?.content).toBe('orphan');
  });

  it('aggregates normalized and adapter-shaped usage payloads', () => {
    const transcript = buildTaskTranscript(run(), [
      message(1, 'usage', {
        input_tokens: 10,
        output_tokens: 2,
        cache_read_tokens: 4,
        total_tokens: 16,
      }),
      message(2, 'usage', { inputTokens: 5, outputTokens: 1, totalTokens: 6 }),
    ]);
    expect(transcript.usage).toEqual({
      inputTokens: 15,
      outputTokens: 3,
      totalTokens: 22,
      cacheReadTokens: 4,
      cacheWriteTokens: null,
      reasoningTokens: null,
    });
  });

  it('synthesizes the final reply from the run result when no text event arrived', () => {
    const transcript = buildTaskTranscript(
      run({ result: { text: 'All done', duration_ms: 4_500, agent_session_id: 'sess-9' } }),
      [message(1, 'tool_call', { call_id: 'c1', name: 'bash', input: { command: 'ls' } })],
    );
    expect(transcript.finalText).toBe('All done');
    expect(transcript.items.at(-1)).toMatchObject({ kind: 'text', text: 'All done' });
    expect(transcript.durationMs).toBe(4_500);
    expect(transcript.agentSessionId).toBe('sess-9');
  });

  it('reads the live session id reported while the run is still active', () => {
    const transcript = buildTaskTranscript(run({ status: 'running', completed_at: null }), [
      message(1, 'session', { cwd: '/tmp/workspaces/atrn_1' }),
      message(2, 'session', { agent_session_id: 'sess-live' }),
      message(3, 'text', { text: 'Working' }),
    ]);
    expect(transcript.agentSessionId).toBe('sess-live');
    expect(transcript.cwd).toBe('/tmp/workspaces/atrn_1');

    const resolved = buildTaskTranscript(run({ result: { agent_session_id: 'sess-final' } }), [
      message(1, 'session', { agent_session_id: 'sess-live' }),
    ]);
    expect(resolved.agentSessionId).toBe('sess-final');
  });

  it('carries the latest todo list and workspace changes', () => {
    const transcript = buildTaskTranscript(
      run({
        result: {
          changes: {
            cwd: '/tmp/workspaces/atrn_1',
            total: 1,
            added: 1,
            deleted: 0,
            files: [{ path: 'src/a.ts', added: 1, deleted: 0, diff: '@@ -0,0 +1 @@\n+x' }],
          },
        },
      }),
      [
        message(1, 'tool_call', {
          call_id: 'todo-1',
          name: 'todo_write',
          input: { todos: [{ content: 'Step one', status: 'completed' }] },
        }),
        message(2, 'tool_result', { call_id: 'todo-1', status: 'completed', content: 'ok' }),
      ],
    );
    expect(transcript.todos).toEqual([{ content: 'Step one', status: 'completed' }]);
    expect(transcript.changes).toMatchObject({
      total: 1,
      added: 1,
      deleted: 0,
      files: [{ path: 'src/a.ts', added: 1, deleted: 0 }],
    });
  });

  it('builds one chronological transcript per run from mixed-run messages', () => {
    const firstRun = run({ id: 'atrn_1', created_at: 1_000 });
    const secondRun = run({ id: 'atrn_2', created_at: 9_000 });
    const timeline = buildTaskTimeline(
      [secondRun, firstRun],
      [
        message(1, 'text', { text: 'Second reply' }, 'atrn_2'),
        message(2, 'text', { text: 'First reply' }, 'atrn_1'),
        message(1, 'thinking', { text: 'First thought' }, 'atrn_1'),
      ],
    );
    expect(timeline.map((entry) => entry.run.id)).toEqual(['atrn_1', 'atrn_2']);
    expect(timeline[0]?.transcript.items.map((item) => item.kind)).toEqual(['reasoning', 'text']);
    expect(timeline[0]?.transcript.finalText).toContain('First reply');
    expect(timeline[1]?.transcript.finalText).toContain('Second reply');
  });

  it('keeps stream errors visible when process rows fold', () => {
    const transcript = buildTaskTranscript(
      run({ status: 'failed', failure_reason: 'agent_error' }),
      [
        message(1, 'text', { text: 'Starting' }),
        message(2, 'thinking', { text: 'Hidden' }),
        message(3, 'error', { message: 'boom' }),
      ],
    );
    expect(visibleTranscriptItems(transcript, { folded: true }).map((item) => item.kind)).toEqual([
      'text',
      'error',
    ]);
  });
});
