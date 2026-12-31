import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { captureTaskWorkspaceSnapshot, collectTaskChanges } from './task-changes.js';

const cleanupDirs: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function createRepository(): { directory: string; baseCommit: string } {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-task-changes-'));
  cleanupDirs.push(directory);
  git(directory, 'init', '--quiet');
  git(directory, 'config', 'user.email', 'runner@example.test');
  git(directory, 'config', 'user.name', 'Runner');
  fs.writeFileSync(path.join(directory, 'keep.txt'), 'one\ntwo\nthree\n');
  fs.writeFileSync(path.join(directory, 'remove.txt'), 'gone\n');
  git(directory, 'add', '.');
  git(directory, 'commit', '--quiet', '-m', 'base');
  return { directory, baseCommit: git(directory, 'rev-parse', 'HEAD') };
}

afterEach(() => {
  for (const directory of cleanupDirs.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('collectTaskChanges', () => {
  it('returns undefined when the task changed nothing', async () => {
    const { directory, baseCommit } = createRepository();
    await expect(
      collectTaskChanges({ directory, baseCommit, env: process.env }),
    ).resolves.toBeUndefined();
  });

  it('reports tracked edits, deletions, and untracked new files with diffs', async () => {
    const { directory, baseCommit } = createRepository();
    fs.writeFileSync(path.join(directory, 'keep.txt'), 'one\nchanged\nthree\n');
    fs.rmSync(path.join(directory, 'remove.txt'));
    fs.writeFileSync(path.join(directory, 'added.txt'), 'brand new\n');

    const changes = await collectTaskChanges({ directory, baseCommit, env: process.env });
    expect(changes).toMatchObject({
      cwd: directory,
      total: 3,
      added: 2,
      deleted: 2,
    });
    const files = Object.fromEntries((changes?.files ?? []).map((file) => [file.path, file]));
    expect(files['keep.txt']).toMatchObject({ added: 1, deleted: 1 });
    expect(files['keep.txt']?.diff).toContain('-two');
    expect(files['keep.txt']?.diff).toContain('+changed');
    expect(files['remove.txt']).toMatchObject({ added: 0, deleted: 1 });
    expect(files['remove.txt']?.diff).toContain('-gone');
    expect(files['added.txt']).toMatchObject({ added: 1, deleted: 0 });
    expect(files['added.txt']?.diff).toContain('+brand new');
    expect(git(directory, 'diff', '--cached', '--name-only')).toBe('');
    expect(git(directory, 'ls-files', '--others', '--exclude-standard')).toContain('added.txt');
  });

  it('never marks untracked files intent-to-add when no private index can be prepared', async () => {
    const { directory, baseCommit } = createRepository();
    fs.writeFileSync(path.join(directory, 'added.txt'), 'brand new\n');
    const previousTmpdir = process.env.TMPDIR;
    process.env.TMPDIR = path.join(directory, 'missing-tmp');
    try {
      await expect(
        collectTaskChanges({ directory, baseCommit, env: process.env }),
      ).resolves.toBeUndefined();
    } finally {
      if (previousTmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmpdir;
    }
    expect(git(directory, 'ls-files', '--others', '--exclude-standard')).toContain('added.txt');
    expect(git(directory, 'status', '--porcelain')).toContain('?? added.txt');
  });

  it('marks binary files without a text diff', async () => {
    const { directory, baseCommit } = createRepository();
    const bytes = Buffer.from([0, 1, 2, 0, 255]);
    fs.writeFileSync(path.join(directory, 'image.bin'), bytes);
    const changes = await collectTaskChanges({ directory, baseCommit, env: process.env });
    expect(changes?.files).toEqual([
      {
        path: 'image.bin',
        added: 0,
        deleted: 0,
        binary: true,
      },
    ]);
  });

  it('reports only changes made after the pre-run snapshot', async () => {
    const { directory } = createRepository();
    fs.appendFileSync(path.join(directory, 'keep.txt'), 'pre-existing edit\n');
    fs.writeFileSync(path.join(directory, 'preexisting-untracked.txt'), 'already here\n');
    const baseline = await captureTaskWorkspaceSnapshot({ directory, env: process.env });
    expect(baseline).not.toBeNull();
    try {
      fs.appendFileSync(path.join(directory, 'keep.txt'), 'task edit\n');
      fs.writeFileSync(path.join(directory, 'task-added.txt'), 'from task\n');
      fs.rmSync(path.join(directory, 'remove.txt'));

      const changes = await collectTaskChanges({ directory, env: process.env, baseline });
      expect(changes).toMatchObject({ cwd: directory, total: 3 });
      const files = Object.fromEntries((changes?.files ?? []).map((file) => [file.path, file]));
      expect(files['keep.txt']?.diff).toContain('+task edit');
      expect(files['keep.txt']?.diff).not.toContain('+pre-existing edit');
      expect(files['task-added.txt']?.diff).toContain('+from task');
      expect(files['remove.txt']).toMatchObject({ added: 0, deleted: 1 });
      expect(files['preexisting-untracked.txt']).toBeUndefined();
      expect(git(directory, 'diff', '--cached', '--name-only')).toBe('');
      expect(git(directory, 'status', '--porcelain')).toContain('?? preexisting-untracked.txt');
    } finally {
      await baseline?.cleanup();
    }
  });

  it('returns undefined when the task changes nothing despite pre-existing dirty state', async () => {
    const { directory } = createRepository();
    fs.appendFileSync(path.join(directory, 'keep.txt'), 'pre-existing edit\n');
    fs.writeFileSync(path.join(directory, 'preexisting-untracked.txt'), 'already here\n');
    const baseline = await captureTaskWorkspaceSnapshot({ directory, env: process.env });
    try {
      await expect(
        collectTaskChanges({ directory, env: process.env, baseline }),
      ).resolves.toBeUndefined();
    } finally {
      await baseline?.cleanup();
    }
  });

  it('reports file-level changes for folders that are not Git repositories', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-task-files-'));
    cleanupDirs.push(directory);
    fs.writeFileSync(path.join(directory, 'existing.md'), 'old\n');
    fs.writeFileSync(path.join(directory, 'remove.png'), 'bytes\n');
    const baseline = await captureTaskWorkspaceSnapshot({ directory, env: process.env });
    expect(baseline?.kind).toBe('files');
    try {
      await expect(
        collectTaskChanges({ directory, env: process.env, baseline }),
      ).resolves.toBeUndefined();

      fs.writeFileSync(path.join(directory, 'existing.md'), 'new content\n');
      fs.writeFileSync(path.join(directory, 'cover.png'), Buffer.alloc(2048, 1));
      fs.rmSync(path.join(directory, 'remove.png'));

      const changes = await collectTaskChanges({ directory, env: process.env, baseline });
      expect(changes).toMatchObject({ cwd: directory, total: 3, added: 0, deleted: 0 });
      expect(changes?.files).toEqual([
        { path: 'cover.png', added: 0, deleted: 0, status: 'added', size: 2048 },
        { path: 'existing.md', added: 0, deleted: 0, status: 'modified', size: 12 },
        { path: 'remove.png', added: 0, deleted: 0, status: 'deleted' },
      ]);
    } finally {
      await baseline?.cleanup();
    }
  });
});
