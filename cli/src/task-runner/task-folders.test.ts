import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { captureGitBaseCommit, resolveTaskSourceFolders } from './task-folders.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function tempDir(prefix = 'provon-task-folders-'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

describe('resolveTaskSourceFolders', () => {
  it('resolves existing folders, expands ~, and returns the primary directory', async () => {
    const root = await tempDir();
    const home = join(root, 'home');
    const secondary = join(root, 'other');
    await mkdir(join(home, 'project'), { recursive: true });
    await mkdir(secondary);
    const resolved = await resolveTaskSourceFolders({
      folders: [
        { path: '~/project', primary: true },
        { path: secondary, primary: false },
      ],
      env: { HOME: home },
    });
    expect(resolved.primaryDir).toBe(join(home, 'project'));
    expect(resolved.folders).toEqual([
      { path: join(home, 'project'), primary: true },
      { path: secondary, primary: false },
    ]);
  });

  it('rejects missing folders, files, and relative paths', async () => {
    const root = await tempDir();
    const file = join(root, 'notes.txt');
    await writeFile(file, 'hello');
    await expect(
      resolveTaskSourceFolders({
        folders: [{ path: join(root, 'missing'), primary: true }],
        env: process.env,
      }),
    ).rejects.toThrow('is not available on this computer');
    await expect(
      resolveTaskSourceFolders({
        folders: [{ path: file, primary: true }],
        env: process.env,
      }),
    ).rejects.toThrow('is not a directory');
    await expect(
      resolveTaskSourceFolders({
        folders: [{ path: 'relative/folder', primary: true }],
        env: process.env,
      }),
    ).rejects.toThrow('must be an absolute path');
    await expect(resolveTaskSourceFolders({ folders: [], env: process.env })).rejects.toThrow(
      'no working folder',
    );
  });

  it('uses a persistent runner-managed workspace when the task has no folders', async () => {
    const root = await tempDir();
    const fallbackDir = join(root, 'workspaces', 'attk_1');
    const resolved = await resolveTaskSourceFolders({
      folders: [],
      env: process.env,
      fallbackDir,
    });
    expect(resolved).toEqual({ primaryDir: fallbackDir, folders: [] });
    const info = await import('node:fs/promises').then((fs) => fs.stat(fallbackDir));
    expect(info.isDirectory()).toBe(true);
  });
});

describe('captureGitBaseCommit', () => {
  it('returns HEAD when the folder is the root of a git work tree', async () => {
    const directory = await tempDir();
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
    git('init', '--quiet');
    git('config', 'user.email', 'runner@example.test');
    git('config', 'user.name', 'Runner');
    await writeFile(join(directory, 'README.md'), 'hello\n');
    git('add', 'README.md');
    git('commit', '--quiet', '-m', 'base');
    const head = git('rev-parse', 'HEAD');
    await expect(captureGitBaseCommit({ directory, env: process.env })).resolves.toBe(head);
    expect(await realpath(directory)).toBeTruthy();
  });

  it('returns null for a plain folder and for a subfolder of a repository', async () => {
    const plain = await tempDir();
    expect(await captureGitBaseCommit({ directory: plain, env: process.env })).toBeNull();

    const repository = await tempDir();
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
    git('init', '--quiet');
    git('config', 'user.email', 'runner@example.test');
    git('config', 'user.name', 'Runner');
    const nested = join(repository, 'packages', 'app');
    await mkdir(nested, { recursive: true });
    await writeFile(join(repository, 'README.md'), 'hello\n');
    git('add', 'README.md');
    git('commit', '--quiet', '-m', 'base');
    expect(await captureGitBaseCommit({ directory: nested, env: process.env })).toBeNull();
  });
});
