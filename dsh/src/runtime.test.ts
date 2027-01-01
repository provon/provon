import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import { ProvonRuntime } from './runtime.js';
import type { Config } from './config.js';
import { TASK_ID_ENV, TASK_RUN_ID_ENV } from '@provon/observability/trace/task-telemetry';

const dirs: string[] = [];
const ctx = { logger: () => ({ info() {}, warn() {}, debug() {} }) } as never;

function testConfig(): Config {
  const dir = mkdtempSync(join(tmpdir(), 'provon-runtime-task-'));
  dirs.push(dir);
  return {
    apiOrigin: 'https://api.example.test',
    apiKey: 'test-key',
    apiKeyEnv: 'PROVON_RUNTIME_TASK_TEST_UNSET',
    mode: 'observe',
    guardEnabled: false,
    traceEnabled: true,
    traceContent: 'full',
    guardFailMode: 'open',
    guardTimeoutMs: 1000,
    flushIntervalMs: 60_000,
    spoolDir: join(dir, 'spool'),
    memoryMode: 'inject',
  };
}

function span(): OTelSpan {
  return {
    trace_id: 'a'.repeat(32),
    span_id: 'b'.repeat(16),
    parent_span_id: null,
    name: 'invoke_agent',
    kind: 'INTERNAL',
    start_ms: 1,
    end_ms: 2,
    status: 'OK',
    conversation_id: 'conv-1',
    user_id: null,
    attributes: {},
    resource_attributes: {},
    scope_name: 'provon.dsh',
    events: [],
  };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe('ProvonRuntime task telemetry tagging', () => {
  it('stamps task and run attributes on exported spans when launched by a task runner', () => {
    const runtime = new ProvonRuntime(ctx, testConfig(), {
      [TASK_ID_ENV]: 'task-1',
      [TASK_RUN_ID_ENV]: 'run-7',
      PROVON_TASK_TRACE_CONFIG: JSON.stringify({ project_id: 'project-1' }),
    });
    const pushed: OTelSpan[][] = [];
    (runtime as unknown as { exporter: { push(spans: readonly OTelSpan[]): void } }).exporter = {
      push: (spans) => {
        pushed.push([...spans]);
      },
    };
    (runtime as unknown as { state: { ready: boolean } }).state.ready = true;

    const original = span();
    runtime.exportSpans([original]);

    expect(pushed).toHaveLength(1);
    expect(pushed[0]![0]!.attributes['provon.task.id']).toBe('task-1');
    expect(pushed[0]![0]!.attributes['provon.task.run.id']).toBe('run-7');
    expect(original.attributes).toEqual({});
  });

  it('keeps concurrent projects and their offline trace batches separate', async () => {
    const config = testConfig();
    const first = new ProvonRuntime(ctx, config, {
      PROVON_TASK_TRACE_CONFIG: JSON.stringify({ project_id: 'project-a' }),
    });
    const second = new ProvonRuntime(ctx, config, {
      PROVON_TASK_TRACE_CONFIG: JSON.stringify({ project_id: 'project-b' }),
    });
    const interactive = new ProvonRuntime(ctx, config, {
      PROVON_PROJECT_ID: 'ambient-project',
      PROVON_ORG_ID: 'ambient-org',
    });
    const requests: Request[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      requests.push(new Request(url, init));
      return Response.json({ context: 'checks' });
    });

    await Promise.all([
      first.spool!.write([{ ...span(), name: 'project-a-span' }]),
      second.spool!.write([{ ...span(), name: 'project-b-span' }]),
    ]);
    expect(interactive.spool).toBeNull();
    await Promise.all([
      first.exporter!.drainSpool(),
      second.exporter!.drainSpool(),
      first.client!.getMemoryContext(),
      second.client!.getMemoryContext(),
      interactive.client!.getMemoryContext(),
      interactive.client!.getGuidesContext(),
    ]);

    const traces = requests.filter((request) => request.url.endsWith('/traces'));
    expect(traces).toHaveLength(2);
    for (const request of traces) {
      const project = request.headers.get('x-provon-project-id');
      expect(['project-a', 'project-b']).toContain(project);
      expect(await request.text()).toContain(`"name":"${project}-span"`);
    }
    expect(
      requests
        .filter((request) => request.method === 'GET')
        .map((request) => request.url)
        .sort(),
    ).toEqual([
      'https://api.example.test/v1/guides/context',
      'https://api.example.test/v1/projects/project-a/memories/context',
      'https://api.example.test/v1/projects/project-b/memories/context',
    ]);
    const checks = requests.find((request) => request.url.endsWith('/guides/context'))!;
    expect(checks.headers.get('authorization')).toBe('Bearer test-key');
    expect(checks.headers.get('x-provon-project-id')).toBeNull();
  });
});
