import { describe, expect, it } from 'vitest';
import type { AgentTaskRun } from '@provon/tasks/tasks';
import { ApiClient } from '$lib/api/client';
import {
  resolveTaskRunConversationId,
  taskRunConversationCandidates,
  taskRunConversationRange,
} from './task-session';

function run(overrides: Partial<AgentTaskRun> = {}): AgentTaskRun {
  return {
    id: 'run_1',
    project_id: 'project_1',
    task_id: 'task_1',
    runner_id: 'runner_1',
    agent: 'claude-code',
    model: null,
    reasoning_effort: null,
    prompt: 'Fix the bug',
    resume_session_id: null,
    status: 'completed',
    attempts: 1,
    max_attempts: 3,
    lease_expires_at: null,
    cancel_requested_at: null,
    dispatched_at: 1_000,
    started_at: 1_000,
    completed_at: 2_000,
    failure_reason: null,
    result: { session_id: 'sess-1' },
    created_at: 1_000,
    updated_at: 2_000,
    ...overrides,
  };
}

function clientReturning(conversationIds: string[], calls: URL[] = []): ApiClient {
  const fetchImpl = (async (request: RequestInfo | URL) => {
    const url = new URL(String(request), 'https://app.example.test');
    calls.push(url);
    return Response.json({
      conversations: conversationIds.map((conversation_id) => ({
        conversation_id,
        status: 'OK',
        started_at: 1_000,
        finished_at: 2_000,
        duration_ms: 1_000,
        trace_count: 1,
        span_count: 1,
        error_span_count: 0,
        models: [],
        user_ids: [],
        input_tokens: 0,
        output_tokens: 0,
        reasoning_output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        total_tokens: 0,
        total_cost_usd: 0,
        input_preview: '',
        output_preview: '',
        first_ingested_at: 2_000,
        last_ingested_at: 2_000,
        updated_at: 2_000,
      })),
    });
  }) as unknown as typeof fetch;
  return new ApiClient({ fetch: fetchImpl, baseUrl: '/_workspace/v1' }).withProject('project_1');
}

describe('task run session resolution', () => {
  it('builds agent-specific conversation candidates and keeps the raw session id fallback', () => {
    expect(taskRunConversationCandidates('claude-code', 'sess-1')).toEqual([
      'claude-code:sess-1',
      'sess-1',
    ]);
    expect(taskRunConversationCandidates('codex', 'sess-1')).toEqual(['codex:sess-1', 'sess-1']);
    expect(taskRunConversationCandidates('deepseek-harness', 'sess-1')).toEqual(['sess-1']);
    expect(taskRunConversationCandidates('claude-code', '  ')).toEqual([]);
    expect(taskRunConversationCandidates('', 'sess-1')).toEqual(['sess-1']);
  });

  it('pads the conversation search window around the run for clock skew and upload delay', () => {
    const range = taskRunConversationRange(
      run({ started_at: 2 * 86_400_000, completed_at: 2 * 86_400_000 + 1_000 }),
      3 * 86_400_000,
    );
    const [start, end] = range.split('-').map(Number);
    expect(start).toBe(2 * 86_400_000 - 24 * 60 * 60 * 1000);
    expect(end).toBe(3 * 86_400_000 + 24 * 60 * 60 * 1000);
  });

  it('prefers an exact agent candidate from the conversation search', async () => {
    const calls: URL[] = [];
    const id = await resolveTaskRunConversationId(
      clientReturning(['codex:sess-1', 'claude-code:sess-1'], calls),
      run({ agent: 'claude-code' }),
      'sess-1',
      10_000,
    );
    expect(id).toBe('claude-code:sess-1');
    expect(calls[0]?.pathname).toBe('/_workspace/v1/projects/project_1/conversations');
    expect(calls[0]?.searchParams.get('search')).toBe('sess-1');
    expect(calls[0]?.searchParams.get('range')).toBe(
      taskRunConversationRange(run({ agent: 'claude-code' }), 10_000),
    );
  });

  it('resolves a live session before the run reports a final result', async () => {
    const id = await resolveTaskRunConversationId(
      clientReturning(['claude-code:sess-live']),
      run({ status: 'running', completed_at: null, result: null }),
      'sess-live',
      10_000,
    );
    expect(id).toBe('claude-code:sess-live');
  });

  it('falls back to a conversation whose id ends with the session id', async () => {
    const generic = await resolveTaskRunConversationId(
      clientReturning(['generic:sess-1']),
      run({ agent: 'claude-code', result: { session_id: 'sess-1' } }),
      'sess-1',
      10_000,
    );
    expect(generic).toBe('generic:sess-1');

    // Codex rollout transcript files encode the thread id with a date prefix.
    const rollout = await resolveTaskRunConversationId(
      clientReturning(['codex:rollout-2026-12-28T12-00-00-sess-1']),
      run({ agent: 'codex' }),
      'sess-1',
      10_000,
    );
    expect(rollout).toBe('codex:rollout-2026-12-28T12-00-00-sess-1');
  });

  it('returns null when the conversation has not been ingested', async () => {
    expect(
      await resolveTaskRunConversationId(clientReturning([]), run(), 'sess-1', 10_000),
    ).toBeNull();
    expect(
      await resolveTaskRunConversationId(clientReturning(['other']), run(), null, 10_000),
    ).toBeNull();
  });
});
