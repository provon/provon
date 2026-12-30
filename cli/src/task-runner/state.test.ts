import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isProcessAlive,
  isRecordedProcess,
  processStartTime,
  readLastLogMessage,
  readLogTail,
  runnerPaths,
} from './state.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'provon-runner-state-'));
  directories.push(directory);
  return directory;
}

describe('runner state paths', () => {
  it('prefers an explicit PROVON_RUNNER_DIR', () => {
    const paths = runnerPaths({ PROVON_RUNNER_DIR: '/tmp/custom-runner' });
    expect(paths.dir).toBe('/tmp/custom-runner');
    expect(paths.state).toBe('/tmp/custom-runner/state.json');
    expect(paths.log).toBe('/tmp/custom-runner/runner.log');
  });

  it('lives beside PROVON_CONFIG_FILE so bundled and terminal CLIs share one daemon', () => {
    const paths = runnerPaths({ PROVON_CONFIG_FILE: '/data/cloud-cli/config.json' });
    expect(paths.dir).toBe('/data/cloud-cli/runner');
  });

  it('falls back to the XDG config directory', () => {
    const paths = runnerPaths({ XDG_CONFIG_HOME: '/home/test-user/.config' });
    expect(paths.dir).toBe('/home/test-user/.config/provon/runner');
  });
});

describe('process and log helpers', () => {
  it('detects the current process as alive and a missing pid as dead', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(0)).toBe(false);
    expect(isProcessAlive(-1)).toBe(false);
  });

  it('matches a recorded pid only while the process started at the recorded time', async () => {
    expect(await isRecordedProcess(process.pid, Date.now())).toBe(true);
    expect(await isRecordedProcess(process.pid, Date.now() - 3_600_000)).toBe(false);
    expect(await isRecordedProcess(process.pid, undefined)).toBe(false);
    expect(await isRecordedProcess(999_999_999, Date.now())).toBe(false);
    if (process.platform !== 'win32') {
      const started = await processStartTime(process.pid);
      expect(started).not.toBeNull();
      expect(Math.abs((started ?? 0) - Date.now())).toBeLessThan(60_000);
    }
  });

  it('returns the trailing log lines', async () => {
    const directory = await tempDir();
    const file = join(directory, 'runner.log');
    await writeFile(file, ['one', 'two', 'three', ''].join('\n'));
    expect(await readLogTail(file, 2)).toBe('two\nthree');
    expect(await readLogTail(join(directory, 'missing.log'), 5)).toBe('');
  });

  it('finds the last timestamped host message after a CLI error envelope', async () => {
    const directory = await tempDir();
    const file = join(directory, 'runner.log');
    await writeFile(
      file,
      [
        '2026-12-25T18:28:35.287Z profile default: Missing credentials.',
        '{',
        '  "ok": false,',
        '  "error": { "code": "runner.no_profiles" }',
        '}',
        '',
      ].join('\n'),
    );
    expect(await readLastLogMessage(file)).toBe('profile default: Missing credentials.');
    expect(await readLastLogMessage(join(directory, 'missing.log'))).toBeNull();
  });
});
