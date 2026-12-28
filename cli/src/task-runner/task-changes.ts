import { execFile } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { TaskChangedFile, TaskChanges } from '@provon/tasks/tasks';
import { taskProcessEnv } from './task-folders.js';

const gitProcess = promisify(execFile);
const GIT_TIMEOUT_MS = 30_000;
const MAX_CHANGED_FILES = 200;
const MAX_FILE_DIFF_BYTES = 48 * 1024;
const MAX_TOTAL_DIFF_BYTES = 160 * 1024;

interface NumstatEntry {
  path: string;
  added: number | null;
  deleted: number | null;
}

function parseNumstat(output: string): NumstatEntry[] {
  const entries: NumstatEntry[] = [];
  for (const record of output.split('\0')) {
    if (!record) continue;
    const first = record.indexOf('\t');
    const second = record.indexOf('\t', first + 1);
    if (first < 0 || second < 0) continue;
    const addedText = record.slice(0, first);
    const deletedText = record.slice(first + 1, second);
    const path = record.slice(second + 1);
    if (!path) continue;
    const added = addedText === '-' ? null : Number.parseInt(addedText, 10);
    const deleted = deletedText === '-' ? null : Number.parseInt(deletedText, 10);
    if (
      (added !== null && !Number.isInteger(added)) ||
      (deleted !== null && !Number.isInteger(deleted))
    ) {
      continue;
    }
    entries.push({ path, added, deleted });
  }
  return entries;
}

/**
 * Work on a private copy of the repository index so marking untracked files
 * intent-to-add never touches the index in the user's own project folder. When
 * the copy cannot be prepared, `isolated` is false and callers must not write
 * to the index at all.
 */
async function prepareGitIndexEnv(
  directory: string,
  env: NodeJS.ProcessEnv,
): Promise<{ env: NodeJS.ProcessEnv; cleanup: () => Promise<void>; isolated: boolean }> {
  const noop = async () => undefined;
  try {
    const { stdout } = await gitProcess('git', ['rev-parse', '--git-path', 'index'], {
      cwd: directory,
      env,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
    });
    const indexPath = resolve(directory, stdout.trim());
    const scratch = await mkdtemp(join(tmpdir(), 'provon-task-changes-'));
    const tempIndex = join(scratch, 'index');
    try {
      await cp(indexPath, tempIndex);
    } catch (error) {
      await rm(scratch, { recursive: true, force: true }).catch(noop);
      throw error;
    }
    return {
      env: { ...env, GIT_INDEX_FILE: tempIndex },
      cleanup: () => rm(scratch, { recursive: true, force: true }).catch(noop),
      isolated: true,
    };
  } catch {
    return { env, cleanup: noop, isolated: false };
  }
}

/**
 * Collect the folder changes one task produced against its base commit.
 *
 * Untracked files are marked intent-to-add in a private index copy so they
 * show up in the same diff as edited and deleted files. Large diffs are
 * omitted and flagged instead of growing the task result without bound.
 */
export async function collectTaskChanges(input: {
  directory: string;
  baseCommit: string;
  env: NodeJS.ProcessEnv;
}): Promise<TaskChanges | undefined> {
  const baseEnv = {
    ...taskProcessEnv(input.env),
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  };
  const prepared = await prepareGitIndexEnv(input.directory, baseEnv);
  const env = prepared.env;
  const git = async (args: string[], maxBuffer = 4 * 1024 * 1024): Promise<string> => {
    const { stdout } = await gitProcess(
      'git',
      ['-c', 'core.hooksPath=.git/hooks', '-c', 'submodule.recurse=false', ...args],
      { cwd: input.directory, env, timeout: GIT_TIMEOUT_MS, maxBuffer },
    );
    return stdout;
  };

  try {
    if (prepared.isolated) {
      try {
        const untracked = (await git(['ls-files', '--others', '--exclude-standard', '-z']))
          .split('\0')
          .filter(Boolean)
          .slice(0, MAX_CHANGED_FILES);
        if (untracked.length > 0) {
          await git(['add', '--intent-to-add', '--', ...untracked]);
        }
      } catch {
        // The tracked diff below still reports existing files.
      }
    }

    let numstat: string;
    try {
      numstat = await git(['diff', '--numstat', '-z', '--no-renames', input.baseCommit, '--']);
    } catch {
      return undefined;
    }
    const entries = parseNumstat(numstat);
    if (entries.length === 0) return undefined;

    const files: TaskChangedFile[] = [];
    let added = 0;
    let deleted = 0;
    let diffBudget = MAX_TOTAL_DIFF_BYTES;
    for (const [index, entry] of entries.entries()) {
      const binary = entry.added === null || entry.deleted === null;
      const fileAdded = entry.added ?? 0;
      const fileDeleted = entry.deleted ?? 0;
      added += fileAdded;
      deleted += fileDeleted;
      if (index >= MAX_CHANGED_FILES) continue;
      if (binary) {
        files.push({ path: entry.path, added: 0, deleted: 0, binary: true });
        continue;
      }
      if (diffBudget <= 0) {
        files.push({ path: entry.path, added: fileAdded, deleted: fileDeleted, oversized: true });
        continue;
      }
      try {
        const diff = await git(
          [
            'diff',
            '--no-color',
            '--no-ext-diff',
            '--no-renames',
            '--unified=3',
            input.baseCommit,
            '--',
            entry.path,
          ],
          MAX_FILE_DIFF_BYTES + 16 * 1024,
        );
        const bytes = Buffer.byteLength(diff, 'utf8');
        if (bytes > MAX_FILE_DIFF_BYTES || bytes > diffBudget) {
          files.push({ path: entry.path, added: fileAdded, deleted: fileDeleted, oversized: true });
          continue;
        }
        diffBudget -= bytes;
        files.push({
          path: entry.path,
          added: fileAdded,
          deleted: fileDeleted,
          diff: diff.replace(/\n$/, ''),
        });
      } catch (error) {
        const oversized =
          (error as NodeJS.ErrnoException | undefined)?.code ===
          'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
        files.push({
          path: entry.path,
          added: fileAdded,
          deleted: fileDeleted,
          ...(oversized ? { oversized: true } : {}),
        });
      }
    }

    return {
      cwd: input.directory,
      files,
      total: entries.length,
      added,
      deleted,
    };
  } finally {
    await prepared.cleanup();
  }
}
