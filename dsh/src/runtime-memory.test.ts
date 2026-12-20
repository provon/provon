import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProvonRuntime } from './runtime.js';
import type { Config } from './config.js';

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'provon-runtime-mem-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function runtimeConfig(dir: string, over: Partial<Config> = {}): Config {
  return {
    apiOrigin: 'http://127.0.0.1:1',
    apiKey: '',
    apiKeyEnv: 'PROVON_RUNTIME_TEST_UNSET',
    projectId: '',
    mode: 'observe',
    guardEnabled: false,
    traceEnabled: false,
    traceContent: 'full',
    guardFailMode: 'open',
    guardTimeoutMs: 1000,
    flushIntervalMs: 60_000,
    spoolDir: join(dir, 'spool'),
    workbenchUrl: '',
    memoryMode: 'inject',
    memoryFile: 'MEMORY.md',
    ...over,
  } as Config;
}

function runtimeFor(dir: string, over?: Partial<Config>): ProvonRuntime {
  const ctx = { logger: () => ({ info() {}, warn() {}, debug() {} }) } as never;
  return new ProvonRuntime(ctx, runtimeConfig(dir, over));
}

describe('ProvonRuntime memory cwd resolution', () => {
  it('resolves the workspace for /provon remember when tracing is disabled', async () => {
    const dir = await tempDir();
    const runtime = runtimeFor(dir);

    // traceEnabled=false routes session events through observe(), which still
    // captures the session header cwd.
    runtime.observeSessionEvent({ id: 's1', header: { cwd: dir } } as never, {
      type: 'session/start',
      seq: 1,
      time: 1,
      data: {},
    });

    const result = await runtime.rememberMemory('s1', {
      kind: 'workflow',
      content: 'A workflow statement written with tracing off.',
    });
    expect(result.path).toBe(join(dir, 'MEMORY.md'));
  });

  it('caches a pre-step cwd hint so the command path can resolve the file', async () => {
    const dir = await tempDir();
    const runtime = runtimeFor(dir);

    await runtime.memoryContext.warm('s2', dir);
    expect(runtime.memoryFilePathFor('s2')).toBe(join(dir, 'MEMORY.md'));

    const result = await runtime.rememberMemory('s2', {
      kind: 'project_convention',
      content: 'A convention remembered after the pre-step hint.',
    });
    expect(result.path).toBe(join(dir, 'MEMORY.md'));
  });
});
