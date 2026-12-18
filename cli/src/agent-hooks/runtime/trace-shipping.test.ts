import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
