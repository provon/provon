import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import { ProvonRuntime } from './runtime.js';
import type { Config } from './config.js';
import { TASK_ID_ENV, TASK_RUN_ID_ENV } from '@provon/observability/trace/task-telemetry';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  delete process.env[TASK_ID_ENV];
  delete process.env[TASK_RUN_ID_ENV];
});

describe('ProvonRuntime task telemetry tagging', () => {
  it('stamps task and run attributes on exported spans when launched by a task runner', () => {
    const dir = mkdtempSync(join(tmpdir(), 'provon-runtime-task-'));
    dirs.push(dir);
    process.env[TASK_ID_ENV] = 'task-1';
    process.env[TASK_RUN_ID_ENV] = 'run-7';

    const ctx = { logger: () => ({ info() {}, warn() {}, debug() {} }) } as never;
    const config = {
      apiOrigin: 'http://127.0.0.1:1',
      apiKey: 'test-key',
      apiKeyEnv: 'PROVON_RUNTIME_TASK_TEST_UNSET',
      projectId: 'project-1',
      mode: 'observe',
      guardEnabled: false,
      traceEnabled: true,
      traceContent: 'full',
      guardFailMode: 'open',
      guardTimeoutMs: 1000,
      flushIntervalMs: 60_000,
      spoolDir: join(dir, 'spool'),
      memoryMode: 'off',
    } as Config;
    const runtime = new ProvonRuntime(ctx, config);
    const pushed: OTelSpan[][] = [];
    (runtime as unknown as { exporter: { push(spans: readonly OTelSpan[]): void } }).exporter = {
      push: (spans) => {
        pushed.push([...spans]);
      },
    };
    (runtime as unknown as { state: { ready: boolean } }).state.ready = true;

    const span: OTelSpan = {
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
    runtime.exportSpans([span]);

    expect(pushed).toHaveLength(1);
    expect(pushed[0]![0]!.attributes['provon.task.id']).toBe('task-1');
    expect(pushed[0]![0]!.attributes['provon.task.run.id']).toBe('run-7');
    expect(span.attributes).toEqual({});
  });
});
