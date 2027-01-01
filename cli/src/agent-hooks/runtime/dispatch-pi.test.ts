import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatch } from './dispatch.js';
import { findPiSessionFile } from './pi-session-files.js';

const uploadMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock('../../ingest/otlp-upload.js', () => ({
  postOtlpTraces: (...args: unknown[]) => uploadMock(...args),
}));

const dirs: string[] = [];
const envKeys = [
  'PI_CODING_AGENT_DIR',
  'OMP_CODING_AGENT_DIR',
  'PROVON_SESSION_STATE_FILE',
  'PROVON_TASK_TRACE_CONFIG',
  'PROVON_TRACE_SYNC',
] as const;
const previousEnv = new Map<string, string | undefined>();

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const key of envKeys) {
    const value = previousEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  uploadMock.mockClear();
});

function setupPiSession(): { root: string; sessionId: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'provon-pi-dispatch-'));
  dirs.push(root);
  const sessionId = 'sid-nested-1';
  const sessionDir = path.join(root, 'sessions', '--demo-project--');
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(
    path.join(sessionDir, `20260101T000000_${sessionId}.jsonl`),
    [
      JSON.stringify({ type: 'session', id: sessionId, version: 1, cwd: '/demo-project' }),
      JSON.stringify({
        type: 'message',
        sessionId,
        message: { role: 'user', content: 'run the tests' },
      }),
    ].join('\n'),
  );
  return { root, sessionId };
}

describe('Pi nested session resolution', () => {
  it('finds the nested session file and uploads its spans without sessionFile', async () => {
    const { root, sessionId } = setupPiSession();
    for (const key of envKeys) previousEnv.set(key, process.env[key]);
    process.env.PI_CODING_AGENT_DIR = root;
    process.env.PROVON_SESSION_STATE_FILE = path.join(root, 'checkpoints.json');
    process.env.PROVON_TASK_TRACE_CONFIG = JSON.stringify({
      project_id: 'p',
      api_url: 'https://api.example.test',
      api_key: 'k',
    });
    process.env.PROVON_TRACE_SYNC = '1';

    const found = findPiSessionFile(path.join(root, 'sessions'), sessionId);
    expect(found).toContain(`_${sessionId}.jsonl`);

    await dispatch(
      ['pi', 'turn_end'],
      JSON.stringify({ hook_event_name: 'turn_end', sessionId, cwd: '/demo-project' }),
    );

    expect(uploadMock).toHaveBeenCalledTimes(1);
    const input = uploadMock.mock.calls[0]![0] as {
      payload: { resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: unknown[] }> }> };
    };
    const spanCount =
      input.payload.resourceSpans?.[0]?.scopeSpans?.reduce(
        (count, scope) => count + (scope.spans?.length ?? 0),
        0,
      ) ?? 0;
    expect(spanCount).toBeGreaterThan(0);
  });

  it('resolves omp sessions from PI_CODING_AGENT_DIR ahead of OMP_CODING_AGENT_DIR', async () => {
    const { root, sessionId } = setupPiSession();
    const legacyRoot = mkdtempSync(path.join(tmpdir(), 'provon-omp-legacy-'));
    dirs.push(legacyRoot);
    for (const key of envKeys) previousEnv.set(key, process.env[key]);
    process.env.PI_CODING_AGENT_DIR = root;
    process.env.OMP_CODING_AGENT_DIR = legacyRoot;
    process.env.PROVON_SESSION_STATE_FILE = path.join(root, 'omp-checkpoints.json');
    process.env.PROVON_TASK_TRACE_CONFIG = JSON.stringify({
      project_id: 'p',
      api_url: 'https://api.example.test',
      api_key: 'k',
    });
    process.env.PROVON_TRACE_SYNC = '1';

    await dispatch(
      ['omp', 'turn_end'],
      JSON.stringify({ hook_event_name: 'turn_end', sessionId, cwd: '/demo-project' }),
    );

    expect(uploadMock).toHaveBeenCalledTimes(1);
    const input = uploadMock.mock.calls[0]![0] as {
      payload: { resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: unknown[] }> }> };
    };
    const spanCount =
      input.payload.resourceSpans?.[0]?.scopeSpans?.reduce(
        (count, scope) => count + (scope.spans?.length ?? 0),
        0,
      ) ?? 0;
    expect(spanCount).toBeGreaterThan(0);
  });

  it('keeps OMP_CODING_AGENT_DIR as the omp fallback when PI_CODING_AGENT_DIR is unset', async () => {
    const { root, sessionId } = setupPiSession();
    for (const key of envKeys) previousEnv.set(key, process.env[key]);
    delete process.env.PI_CODING_AGENT_DIR;
    process.env.OMP_CODING_AGENT_DIR = root;
    process.env.PROVON_SESSION_STATE_FILE = path.join(root, 'omp-legacy-checkpoints.json');
    process.env.PROVON_TASK_TRACE_CONFIG = JSON.stringify({
      project_id: 'p',
      api_url: 'https://api.example.test',
      api_key: 'k',
    });
    process.env.PROVON_TRACE_SYNC = '1';

    await dispatch(
      ['omp', 'turn_end'],
      JSON.stringify({ hook_event_name: 'turn_end', sessionId, cwd: '/demo-project' }),
    );

    expect(uploadMock).toHaveBeenCalledTimes(1);
  });
});
