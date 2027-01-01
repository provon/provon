import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProvonRuntime } from './runtime.js';
import type { Config } from './config.js';

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'provon-runtime-questions-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function runtimeConfig(dir: string, over: Partial<Config> = {}): Config {
  return {
    apiOrigin: 'http://127.0.0.1:1',
    apiKey: 'test-key',
    apiKeyEnv: 'PROVON_RUNTIME_TEST_UNSET',
    mode: 'observe',
    guardEnabled: false,
    traceEnabled: false,
    traceContent: 'full',
    guardFailMode: 'open',
    guardTimeoutMs: 1000,
    flushIntervalMs: 60_000,
    spoolDir: join(dir, 'spool'),
    memoryMode: 'off',
    ...over,
  } as Config;
}

function runtimeFor(dir: string, over?: Partial<Config>): ProvonRuntime {
  const ctx = { logger: () => ({ info() {}, warn() {}, debug() {} }) } as never;
  return new ProvonRuntime(ctx, runtimeConfig(dir, over), {
    PROVON_TASK_TRACE_CONFIG: JSON.stringify({ project_id: 'project-1' }),
  });
}

function toolCall(
  callId: string,
  name = 'ask_user_question',
  args: unknown = { question: 'Which package manager?' },
) {
  return {
    type: 'tool/call',
    seq: 1,
    time: 1,
    data: { callId, name, arguments: args },
  } as const;
}

function toolResult(callId: string, text: string, extra: Record<string, unknown> = {}) {
  return {
    type: 'tool/result',
    seq: 2,
    time: 2,
    data: {
      message: {
        toolCallId: callId,
        content: [{ type: 'text', text }],
      },
      ...extra,
    },
  } as const;
}

describe('ProvonRuntime ask-user capture', () => {
  it('captures a person answer from the tool/result event into the question ledger', async () => {
    const dir = await tempDir();
    const runtime = runtimeFor(dir);
    const capture = vi.spyOn(runtime.client!, 'captureQuestionAnswer').mockResolvedValue(true);

    runtime.observeSessionEvent({ id: 's1', header: { cwd: '/repo' } } as never, toolCall('c1'));
    runtime.observeSessionEvent(
      { id: 's1', header: { cwd: '/repo' } } as never,
      toolResult('c1', 'User has answered your questions: "Which package manager?"="pnpm".'),
    );

    expect(capture).toHaveBeenCalledWith({
      external_key: 'ask:dsh:s1:c1',
      prompt: { question: 'Which package manager?' },
      origin: 'ask_tool',
      origin_ref: { agent: 'dsh', session_id: 's1', tool_use_id: 'c1', cwd: '/repo' },
      answer: { text: 'pnpm' },
    });
  });

  it('does not capture failed results or calls Provon already answered', async () => {
    const dir = await tempDir();
    const runtime = runtimeFor(dir);
    const capture = vi.spyOn(runtime.client!, 'captureQuestionAnswer').mockResolvedValue(true);

    runtime.observeSessionEvent({ id: 's2' } as never, toolCall('c2'));
    runtime.observeSessionEvent(
      { id: 's2' } as never,
      toolResult('c2', 'permission denied', { error: { code: 'denied' } }),
    );

    runtime.observeSessionEvent({ id: 's3' } as never, toolCall('c3'));
    runtime.forgetPendingQuestion('s3', 'c3');
    runtime.observeSessionEvent({ id: 's3' } as never, toolResult('c3', 'pnpm'));

    expect(capture).not.toHaveBeenCalled();
  });

  it('ignores non-question tools', async () => {
    const dir = await tempDir();
    const runtime = runtimeFor(dir);
    const capture = vi.spyOn(runtime.client!, 'captureQuestionAnswer').mockResolvedValue(true);

    runtime.observeSessionEvent({ id: 's4' } as never, toolCall('c4', 'Bash', { command: 'ls' }));
    runtime.observeSessionEvent({ id: 's4' } as never, toolResult('c4', 'dist'));

    expect(capture).not.toHaveBeenCalled();
  });
});
