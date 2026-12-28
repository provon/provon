import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CliRuntime } from '../cli-runtime.js';
import { runTaskRunner } from './runner.js';
import { runnerPaths, writePidRecord } from './state.js';

const directories: string[] = [];
const children: ReturnType<typeof spawn>[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'provon-task-runner-'));
  directories.push(directory);
  return directory;
}

function liveChild(): { pid: number } {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  });
  children.push(child);
  if (!child.pid) throw new Error('child process did not start');
  return { pid: child.pid };
}

describe('runTaskRunner', () => {
  it('refuses to start while another live runner owns the state directory', async () => {
    const directory = await tempDir();
    const env = { PROVON_RUNNER_DIR: directory };
    const paths = runnerPaths(env);
    const child = liveChild();
    await writePidRecord(paths, {
      pid: child.pid,
      entry: 'provon',
      cliVersion: '0.0.0',
      startedAt: Date.now(),
    });
    const runtime = { env } as unknown as CliRuntime;
    await expect(
      runTaskRunner({ runtime, version: '0.0.0' }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'runner.already_running' });
  });

  it('ignores a pid record whose process was started at another time', async () => {
    const directory = await tempDir();
    const env = { PROVON_RUNNER_DIR: directory };
    const paths = runnerPaths(env);
    const child = liveChild();
    await writePidRecord(paths, {
      pid: child.pid,
      entry: 'provon',
      cliVersion: '0.0.0',
      startedAt: Date.now() - 3_600_000,
    });
    const runtime = {
      env,
      authStore: { read: async () => null },
      fetchImpl: async () => {
        throw new Error('offline');
      },
    } as unknown as CliRuntime;
    await expect(
      runTaskRunner({ runtime, version: '0.0.0' }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'runner.no_profiles' });
  });
});
