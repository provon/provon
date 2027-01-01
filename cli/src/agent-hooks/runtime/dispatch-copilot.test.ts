import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatch } from './dispatch.js';

const uploadMock = vi.hoisted(() => vi.fn(async () => true));
const projectionCalls = vi.hoisted(
  () => [] as Array<{ text: string; options: Record<string, unknown> }>,
);

vi.mock('../../ingest/otlp-upload.js', () => ({
  postOtlpTraces: (...args: unknown[]) => uploadMock(...args),
}));

vi.mock('../../ingest/transcript-projection.js', async () => {
  const actual = await vi.importActual<typeof import('../../ingest/transcript-projection.js')>(
    '../../ingest/transcript-projection.js',
  );
  return {
    ...actual,
    projectTranscriptText: (
      text: string,
      options: Parameters<typeof actual.projectTranscriptText>[1] = {},
    ) => {
      projectionCalls.push({ text, options: (options ?? {}) as Record<string, unknown> });
      // Feed a valid Copilot events.jsonl fixture to the real projector so this
      // test exercises dispatch's Copilot transcript resolution, not the parser.
      const sessionId = String(options.fallbackSessionId ?? 'probe');
      const fixture = [
        JSON.stringify({
          type: 'session.start',
          data: {
            sessionId,
            copilotVersion: '1.0.121',
            selectedModel: 'test-model',
            context: { cwd: '/repo' },
          },
          id: 'e0',
          timestamp: '2026-12-24T00:00:00.000Z',
          parentId: null,
        }),
        JSON.stringify({
          type: 'user.message',
          data: { content: text.trim() || 'empty' },
          id: 'e1',
          timestamp: '2026-12-24T00:00:01.000Z',
          parentId: 'e0',
        }),
      ].join('\n');
      return actual.projectTranscriptText(fixture, options);
    },
  };
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'provon-copilot-dispatch-'));
  uploadMock.mockClear();
  uploadMock.mockResolvedValue(true);
  projectionCalls.length = 0;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function stubTraceTarget(): void {
  vi.stubEnv(
    'PROVON_TASK_TRACE_CONFIG',
    JSON.stringify({
      project_id: 'proj_copilot',
      api_url: 'https://api.example.test',
      otel_url: 'https://otel.example.test/v1',
      api_key: 'sk_test',
    }),
  );
  vi.stubEnv('PROVON_SESSION_STATE_FILE', path.join(dir, 'copilot-cp.json'));
  vi.stubEnv('PROVON_TRACE_SYNC', '1');
}

function writeCopilotEvents(copilotHome: string, sessionId: string): string {
  const eventsPath = path.join(copilotHome, 'session-state', sessionId, 'events.jsonl');
  mkdirSync(path.dirname(eventsPath), { recursive: true });
  writeFileSync(eventsPath, '{"type":"user.message"}\n');
  return eventsPath;
}

describe('Copilot transcript resolution', () => {
  it('finds session-state events.jsonl by camelCase sessionId when no transcript path is present', async () => {
    stubTraceTarget();
    const sessionId = '655593fc-710e-4222-8b47-2a04f597c803';
    const copilotHome = path.join(dir, 'copilot-home');
    const eventsPath = writeCopilotEvents(copilotHome, sessionId);
    vi.stubEnv('COPILOT_HOME', copilotHome);

    await dispatch(
      ['copilot', 'sessionEnd'],
      JSON.stringify({
        sessionId,
        timestamp: 1798047421765,
        cwd: '/repo',
        reason: 'complete',
      }),
    );

    expect(projectionCalls).toHaveLength(1);
    expect(projectionCalls[0]!.options.filePath).toBe(eventsPath);
    expect(projectionCalls[0]!.options.fallbackSessionId).toBe(sessionId);
    expect(projectionCalls[0]!.options.resourceAttributes).toMatchObject({
      'provon.source': 'copilot',
      'provon.hook': 'sessionEnd',
      'provon.session_id': sessionId,
    });
    expect(uploadMock).toHaveBeenCalledTimes(1);
  });

  it('prefers an explicit payload transcriptPath over the session-state path', async () => {
    stubTraceTarget();
    const sessionId = '655593fc-710e-4222-8b47-2a04f597c803';
    const copilotHome = path.join(dir, 'copilot-home');
    writeCopilotEvents(copilotHome, sessionId);
    vi.stubEnv('COPILOT_HOME', copilotHome);
    const explicitPath = path.join(dir, 'explicit-events.jsonl');
    writeFileSync(explicitPath, '{"type":"user.message"}\n');

    await dispatch(
      ['copilot', 'agentStop'],
      JSON.stringify({
        sessionId,
        timestamp: 1798047421511,
        cwd: '/repo',
        transcriptPath: explicitPath,
        stopReason: 'end_turn',
        stop_hook_active: false,
      }),
    );

    expect(projectionCalls).toHaveLength(1);
    expect(projectionCalls[0]!.options.filePath).toBe(explicitPath);
    expect(projectionCalls[0]!.options.fallbackSessionId).toBe(sessionId);
    expect(uploadMock).toHaveBeenCalledTimes(1);
  });

  it('stops without projecting when neither a transcript path nor a session file exists', async () => {
    stubTraceTarget();
    vi.stubEnv('COPILOT_HOME', path.join(dir, 'empty-copilot-home'));

    await dispatch(
      ['copilot', 'sessionEnd'],
      JSON.stringify({
        sessionId: 'missing-session',
        timestamp: 1798047421765,
        cwd: '/repo',
        reason: 'complete',
      }),
    );

    expect(projectionCalls).toHaveLength(0);
    expect(uploadMock).not.toHaveBeenCalled();
  });
});
