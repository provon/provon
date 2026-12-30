import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectTranscriptText } from '../../ingest/transcript-projection.js';
import type { ResolvedTraceTarget } from './identity.js';
import { barrierTargetTimeoutMs, dispatch, shipProjectedIncremental } from './dispatch.js';
import { createSessionCheckpointStore } from './session-checkpoint-store.js';

const uploadMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock('../../ingest/otlp-upload.js', () => ({
  postOtlpTraces: (...args: unknown[]) => uploadMock(...args),
}));

function spanCount(payload: unknown): number {
  const p = payload as {
    resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: unknown[] }> }>;
  };
  return (
    p.resourceSpans?.[0]?.scopeSpans?.reduce((n, scope) => n + (scope.spans?.length ?? 0), 0) ?? 0
  );
}

function uploadedSpans(
  call: unknown,
): Array<{ spanId?: string; startTimeUnixNano?: string; name?: string }> {
  const payload = (
    call as {
      payload?: {
        resourceSpans?: Array<{
          scopeSpans?: Array<{ spans?: Array<{ startTimeUnixNano?: string }> }>;
        }>;
      };
    }
  )?.payload;
  return (
    payload?.resourceSpans?.flatMap((resource) =>
      (resource.scopeSpans ?? []).flatMap((scope) => scope.spans ?? []),
    ) ?? []
  );
}

function otlpAttributes(span: unknown): Record<string, string> {
  const list = (span as { attributes?: Array<{ key: string; value?: { stringValue?: string } }> })
    ?.attributes;
  const out: Record<string, string> = {};
  for (const kv of list ?? []) {
    if (typeof kv.value?.stringValue === 'string') out[kv.key] = kv.value.stringValue;
  }
  return out;
}

function uploadedStartMs(spans: ReturnType<typeof uploadedSpans>): number[] {
  return spans.map((span) => Number(BigInt(span.startTimeUnixNano ?? '0') / 1_000_000n));
}

const target: ResolvedTraceTarget = {
  projectId: 'proj_1',
  apiUrl: 'https://api.example.test',
  otelUrl: 'https://otel.example.test/v1',
  apiKey: 'sk_test',
  guardFailMode: 'open',
};

function projectedWith(messages: string[]): ReturnType<typeof projectTranscriptText> {
  const text = messages.join('\n');
  return projectTranscriptText(text, { filePath: '/repo/session-x.jsonl' });
}

const transcriptLine = (uuid: string, role: string, text: string) =>
  JSON.stringify({
    type: role,
    uuid,
    sessionId: 'sess-ship',
    timestamp: '2026-03-06T15:00:00.000Z',
    message: { role, content: text },
  });

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'provon-ship-'));
  uploadMock.mockClear();
  uploadMock.mockResolvedValue(true);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('shipProjectedIncremental', () => {
  it('attributes new event spans to the task run while keeping the shared session root untagged', async () => {
    vi.stubEnv('PROVON_TASK_ID', 'task-1');
    vi.stubEnv('PROVON_TASK_RUN_ID', 'run-1');
    const store = createSessionCheckpointStore({ filePath: path.join(dir, 'cp-run.json') });
    const run1Projected = projectedWith([
      transcriptLine('u1', 'user', 'first turn'),
      transcriptLine('a1', 'assistant', 'first answer'),
    ]);
    const rootSpanId = run1Projected.spans.find((span) => span.parent_span_id === null)!.span_id;
    await shipProjectedIncremental({
      target,
      projected: run1Projected,
      label: 'run-1',
      checkpointStore: store,
    });
    const run1Spans = uploadedSpans(uploadMock.mock.calls[0]![0]);
    expect(run1Spans.length).toBeGreaterThan(1);
    const run1ChildIds = new Set<string>();
    for (const span of run1Spans) {
      const attrs = otlpAttributes(span);
      if (String(span['spanId']) === rootSpanId) {
        expect(attrs['provon.task.id']).toBeUndefined();
        expect(attrs['provon.task.run.id']).toBeUndefined();
        continue;
      }
      run1ChildIds.add(String(span['spanId']));
      expect(attrs['provon.task.id']).toBe('task-1');
      expect(attrs['provon.task.run.id']).toBe('run-1');
    }
    expect(run1ChildIds.size).toBeGreaterThan(0);

    uploadMock.mockClear();
    vi.stubEnv('PROVON_TASK_RUN_ID', 'run-2');
    const run2Projected = projectedWith([
      transcriptLine('u1', 'user', 'first turn'),
      transcriptLine('a1', 'assistant', 'first answer'),
      transcriptLine('u2', 'user', 'second turn'),
    ]);
    await shipProjectedIncremental({
      target,
      projected: run2Projected,
      label: 'run-2',
      checkpointStore: store,
      forceRoot: true,
    });
    const run2Spans = uploadedSpans(uploadMock.mock.calls[0]![0]);
    expect(run2Spans.some((span) => String(span['spanId']) === rootSpanId)).toBe(true);
    for (const span of run2Spans) {
      const attrs = otlpAttributes(span);
      if (String(span['spanId']) === rootSpanId) {
        expect(attrs['provon.task.id']).toBeUndefined();
        expect(attrs['provon.task.run.id']).toBeUndefined();
        continue;
      }
      expect(attrs['provon.task.id']).toBe('task-1');
      expect(attrs['provon.task.run.id']).toBe('run-2');
      expect(run1ChildIds.has(String(span['spanId']))).toBe(false);
    }
  });

  it('omits an unchanged root on the next pass but sends it when forced', async () => {
    const store = createSessionCheckpointStore({ filePath: path.join(dir, 'cp.json') });
    const projected = projectedWith([
      transcriptLine('u1', 'user', 'hello'),
      transcriptLine('a1', 'assistant', 'hi there'),
    ]);

    await shipProjectedIncremental({ target, projected, label: 'test', checkpointStore: store });
    expect(uploadMock).toHaveBeenCalledTimes(1);
    const firstPayload = uploadMock.mock.calls[0]![0] as { payload: unknown };
    const firstCount = spanCount(firstPayload.payload);
    expect(firstCount).toBe(projected.spans.length);
    expect(firstCount).toBeGreaterThan(1);

    const conversationId = projected.spans.find((s) => s.parent_span_id === null)!.conversation_id!;
    expect(store.loadTrace(conversationId)?.ackedSpanIds).toHaveLength(firstCount - 1);

    // Same transcript re-projected in a fresh process: children are acked.
    const reloadedStore = createSessionCheckpointStore({ filePath: path.join(dir, 'cp.json') });
    uploadMock.mockClear();
    await shipProjectedIncremental({
      target,
      projected,
      label: 'test',
      checkpointStore: reloadedStore,
    });
    expect(uploadMock).not.toHaveBeenCalled();

    uploadMock.mockClear();
    await shipProjectedIncremental({
      target,
      projected,
      label: 'test',
      checkpointStore: reloadedStore,
      forceRoot: true,
    });
    expect(uploadMock).toHaveBeenCalledTimes(1);
    const forcedCount = spanCount((uploadMock.mock.calls[0]![0] as { payload: unknown }).payload);
    expect(forcedCount).toBe(1); // root only
  });

  it('serializes concurrent reconciliations for one conversation target', async () => {
    const store = createSessionCheckpointStore({ filePath: path.join(dir, 'cp.json') });
    const projected = projectedWith([transcriptLine('u1', 'user', 'concurrent')]);

    await Promise.all([
      shipProjectedIncremental({ target, projected, label: 'a', checkpointStore: store }),
      shipProjectedIncremental({ target, projected, label: 'b', checkpointStore: store }),
    ]);

    expect(uploadMock).toHaveBeenCalledTimes(1);
  });

  it('replays children when the server rejects the batch and only acks on success', async () => {
    const store = createSessionCheckpointStore({ filePath: path.join(dir, 'cp.json') });
    const projected = projectedWith([transcriptLine('u1', 'user', 'hello')]);
    const conversationId = projected.spans.find((s) => s.parent_span_id === null)!.conversation_id!;

    uploadMock.mockResolvedValueOnce(false);
    await shipProjectedIncremental({ target, projected, label: 'test', checkpointStore: store });
    expect(store.loadTrace(conversationId)).toBeNull();

    uploadMock.mockResolvedValueOnce(true);
    await shipProjectedIncremental({ target, projected, label: 'test', checkpointStore: store });
    expect(store.loadTrace(conversationId)?.ackedSpanIds.length).toBeGreaterThan(0);
  });

  it('ships only new children when the transcript grows between hooks', async () => {
    const store = createSessionCheckpointStore({ filePath: path.join(dir, 'cp.json') });
    const first = projectedWith([transcriptLine('u1', 'user', 'first')]);
    await shipProjectedIncremental({
      target,
      projected: first,
      label: 't',
      checkpointStore: store,
    });
    uploadMock.mockClear();

    const grown = projectedWith([
      transcriptLine('u1', 'user', 'first'),
      transcriptLine('a1', 'assistant', 'second turn'),
    ]);
    await shipProjectedIncremental({
      target,
      projected: grown,
      label: 't',
      checkpointStore: store,
    });

    const uploaded = spanCount((uploadMock.mock.calls[0]![0] as { payload: unknown }).payload);
    // The one new assistant span; the unchanged root and first user span are omitted.
    expect(uploaded).toBe(1);
  });
});

describe('new host evidence dispatch', () => {
  function stubTraceTarget(): void {
    vi.stubEnv(
      'PROVON_TRACE_CONFIG',
      JSON.stringify({
        project_id: 'proj_new_host',
        api_url: 'https://api.example.test',
        otel_url: 'https://otel.example.test/v1',
        api_key: 'sk_test',
      }),
    );
    vi.stubEnv('PROVON_SESSION_STATE_FILE', path.join(dir, 'new-host-cp.json'));
    vi.stubEnv('PROVON_TRACE_SYNC', '1');
  }

  it('projects Hermes v1.0.8 extra-nested post_llm_call payloads', async () => {
    stubTraceTarget();
    await dispatch(
      ['hermes', 'postLlmCall'],
      JSON.stringify({
        hook_event_name: 'post_llm_call',
        tool_name: null,
        tool_input: null,
        session_id: 'session_h',
        cwd: '/repo',
        profile: 'default',
        extra: {
          user_message: 'Run the tests.',
          assistant_response: 'All tests passed.',
          conversation_history: [{ role: 'user', content: 'Run the tests.' }],
          model: 'test-model',
          platform: 'cli',
        },
      }),
    );
    expect(uploadMock).toHaveBeenCalledTimes(1);
    const call = uploadMock.mock.calls[0]![0];
    const uploaded = JSON.stringify(call);
    expect(uploaded).toContain('hermes:session_h');
    expect(uploaded).toContain('All tests passed.');
    const spans = uploadedSpans(call);
    expect(spans.length).toBeGreaterThan(1);
    expect(uploadedStartMs(spans).every((start) => start > 0)).toBe(true);
  });

  it('stays compatible with top-level Hermes fields', async () => {
    stubTraceTarget();
    await dispatch(
      ['hermes', 'postLlmCall'],
      JSON.stringify({
        hook_event_name: 'post_llm_call',
        session_id: 'session_top',
        cwd: '/repo',
        model: 'test-model',
        conversation_history: [{ role: 'user', content: 'Run the tests.' }],
        assistant_response: 'All tests passed.',
      }),
    );
    expect(uploadMock).toHaveBeenCalledTimes(1);
    const uploaded = JSON.stringify(uploadMock.mock.calls[0]![0]);
    expect(uploaded).toContain('hermes:session_top');
    expect(
      spanCount((uploadMock.mock.calls[0]![0] as { payload: unknown }).payload),
    ).toBeGreaterThan(1);
  });

  it('snapshots ZCode temporary transcripts with the payload session identity', async () => {
    stubTraceTarget();
    const transcriptPath = path.join(dir, 'zcode-transcript.jsonl');
    writeFileSync(
      transcriptPath,
      JSON.stringify({
        type: 'user',
        uuid: 'zcode-u1',
        timestamp: '2026-12-24T00:00:00.000Z',
        message: { role: 'user', content: 'Check this file.' },
      }),
    );
    await dispatch(
      ['zcode', 'postToolUse'],
      JSON.stringify({
        hook_event_name: 'PostToolUse',
        session_id: 'session_z',
        cwd: '/repo',
        transcript_path: transcriptPath,
      }),
    );
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(uploadMock.mock.calls[0]![0])).toContain('claude-code:session_z');
  });

  it('resolves Kimi wire transcripts from the session id when no path is present', async () => {
    stubTraceTarget();
    const kimiHome = path.join(dir, 'kimi-home');
    const wireFile = path.join(
      kimiHome,
      'sessions',
      'wd_workspace_abc',
      'session_abc',
      'agents',
      'main',
      'wire.jsonl',
    );
    mkdirSync(path.dirname(wireFile), { recursive: true });
    writeFileSync(
      wireFile,
      JSON.stringify({
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Hello Kimi.' }],
          id: 'msg_k1',
          origin: { kind: 'user' },
        },
      }),
    );
    vi.stubEnv('KIMI_CODE_HOME', kimiHome);
    await dispatch(
      ['kimi', 'sessionStart'],
      JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: 'session_abc',
        cwd: '/repo',
      }),
    );
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(uploadMock.mock.calls[0]![0])).toContain('kimi:session_abc');
  });

  it('synthesizes TRAE event evidence with receive-time timestamps for PostToolUse payloads', async () => {
    stubTraceTarget();
    const before = Date.now();
    await dispatch(
      ['trae', 'postToolUse'],
      JSON.stringify({
        hook_event_name: 'PostToolUse',
        session_id: 'session_t',
        cwd: '/repo',
        workspace_roots: ['/repo'],
        tool_use_id: 'tool-t1',
        tool_name: 'RunCommand',
        tool_input: { command: 'pnpm test' },
        tool_response: { output: 'tests passed' },
      }),
    );
    expect(uploadMock).toHaveBeenCalledTimes(1);
    const call = uploadMock.mock.calls[0]![0];
    const uploaded = JSON.stringify(call);
    expect(uploaded).toContain('trae:session_t');
    expect(uploaded).toContain('RunCommand');
    const spans = uploadedSpans(call);
    expect(spans.length).toBeGreaterThan(1);
    const starts = uploadedStartMs(spans);
    expect(Math.min(...starts)).toBeGreaterThanOrEqual(before);
    expect(new Set(starts).size).toBeGreaterThan(1);
  });

  it('uses the payload timestamp for TRAE synthetic records when present', async () => {
    stubTraceTarget();
    const eventTime = Date.UTC(2026, 11, 24, 1, 2, 3);
    await dispatch(
      ['trae', 'stop'],
      JSON.stringify({
        hook_event_name: 'Stop',
        session_id: 'session_t_ts',
        cwd: '/repo',
        timestamp: eventTime,
        last_assistant_message: 'Done.',
      }),
    );
    expect(uploadMock).toHaveBeenCalledTimes(1);
    const call = uploadMock.mock.calls[0]![0];
    const starts = uploadedStartMs(uploadedSpans(call));
    expect(Math.min(...starts)).toBe(eventTime);
  });

  it('projects WorkBuddy tree transcripts with the payload session identity', async () => {
    stubTraceTarget();
    const transcriptPath = path.join(dir, 'projects', '-repo', 'sess-w.jsonl');
    mkdirSync(path.dirname(transcriptPath), { recursive: true });
    writeFileSync(
      transcriptPath,
      [
        JSON.stringify({
          id: 'u1',
          type: 'message',
          role: 'user',
          parentId: '',
          sessionId: 'parent-sess',
          content: [{ type: 'input_text', text: 'Run tests.' }],
        }),
        JSON.stringify({
          id: 'a1',
          type: 'message',
          role: 'assistant',
          parentId: 'u1',
          sessionId: 'parent-sess',
          content: [{ type: 'output_text', text: 'Done.' }],
        }),
      ].join('\n'),
    );
    await dispatch(
      ['workbuddy', 'stop'],
      JSON.stringify({
        hook_event_name: 'Stop',
        session_id: 'sess-w',
        cwd: '/repo',
        transcript_path: transcriptPath,
      }),
    );
    expect(uploadMock).toHaveBeenCalledTimes(1);
    const uploaded = JSON.stringify(uploadMock.mock.calls[0]![0]);
    expect(uploaded).toContain('workbuddy:sess-w');
    expect(uploaded).toContain('Run tests.');
  });

  it('projects MiniMax canonical messages.jsonl payloads', async () => {
    stubTraceTarget();
    const sessionId = 'mvs_dispatch_1';
    const encoded = Buffer.from(sessionId, 'utf8').toString('base64url');
    const transcriptPath = path.join(
      dir,
      'v2',
      'sessions',
      '2026',
      '12',
      '24',
      `10-00-00-000-session_${encoded}`,
      'messages.jsonl',
    );
    mkdirSync(path.dirname(transcriptPath), { recursive: true });
    writeFileSync(
      transcriptPath,
      JSON.stringify({
        message_id: 'msg-m1',
        turn_id: 'turn-1',
        message: { role: 'user', content: 'Hello MiniMax.', timestamp: 1_700_000_000_000 },
      }),
    );
    await dispatch(
      ['minimax', 'sessionStart'],
      JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: sessionId,
        cwd: '/repo',
        transcript_path: transcriptPath,
      }),
    );
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(uploadMock.mock.calls[0]![0])).toContain(`minimax:${sessionId}`);
  });
});

describe('barrier shared deadline', () => {
  it('caps a fresh deadline at the per-target cap', () => {
    expect(barrierTargetTimeoutMs(10_000 + 11_000, 10_000)).toBe(6_000);
  });

  it('shrinks the budget available to later serial targets', () => {
    expect(barrierTargetTimeoutMs(20_000, 15_000)).toBe(5_000);
  });

  it('never returns a non-positive timeout once the deadline passed', () => {
    expect(barrierTargetTimeoutMs(10_000, 10_050)).toBe(1);
  });

  it('passes the barrier cap as the upload timeout for PreCompact', async () => {
    const transcriptPath = path.join(dir, 'precompact.jsonl');
    writeFileSync(
      transcriptPath,
      JSON.stringify({
        type: 'user',
        uuid: 'u-barrier',
        sessionId: 'sess-barrier',
        timestamp: '2026-03-06T15:00:00.000Z',
        message: { role: 'user', content: 'before compaction' },
      }),
    );
    vi.stubEnv(
      'PROVON_TRACE_CONFIG',
      JSON.stringify([
        {
          project_id: 'proj_barrier',
          api_url: 'https://api.example.test',
          otel_url: 'https://otel.example.test/v1',
          api_key: 'sk_test',
        },
      ]),
    );
    vi.stubEnv('PROVON_SESSION_STATE_FILE', path.join(dir, 'barrier-cp.json'));
    vi.stubEnv('PROVON_TRACE_SYNC', '1');

    await dispatch(
      ['claude', 'preCompact'],
      JSON.stringify({ hook_event_name: 'PreCompact', transcript_path: transcriptPath }),
    );

    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(uploadMock.mock.calls[0]![0]).toMatchObject({ timeoutMs: 6_000 });
  });
});
