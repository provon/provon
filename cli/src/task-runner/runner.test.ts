import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CliRuntime } from '../cli-runtime.js';
import { runTaskRunner, runnerStateMatchesSelection, taskTelemetryEnvironment } from './runner.js';
import { runnerPaths, writePidRecord, type TaskRunnerState } from './state.js';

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

describe('runnerStateMatchesSelection', () => {
  const state: TaskRunnerState = {
    version: 1,
    deviceId: 'device',
    deviceName: 'device',
    pid: 1,
    entry: 'provon',
    cliVersion: '0.0.0',
    startedAt: 1,
    profiles: {
      default: { projectId: 'project', runners: { 'claude-code': 'runner-1' } },
    },
  };

  it('matches the same connected agents regardless of key order', () => {
    expect(runnerStateMatchesSelection(state, { default: ['claude-code'] })).toBe(true);
  });

  it('detects newly connected and removed agents', () => {
    expect(runnerStateMatchesSelection(state, { default: ['claude-code', 'codex'] })).toBe(false);
    expect(runnerStateMatchesSelection(state, {})).toBe(false);
  });

  it('does not restart when the desired selection is unknown', () => {
    expect(runnerStateMatchesSelection(state, null)).toBe(true);
  });
});

describe('taskTelemetryEnvironment', () => {
  it('carries the task project credentials and keeps memory injection enabled', () => {
    const env = taskTelemetryEnvironment(
      { projectId: 'project', apiUrl: 'http://127.0.0.1:3001', agentToken: 'sk_test' },
      { task_id: 'task', id: 'run' },
    );
    expect(JSON.parse(env['PROVON_TASK_TRACE_CONFIG']!)).toEqual({
      project_id: 'project',
      api_key: 'sk_test',
      api_url: 'http://127.0.0.1:3001',
      guard_fail_mode: 'open',
      memory_mode: 'inject',
    });
  });
});
