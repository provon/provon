import { execFile } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { TaskChangedFile, TaskChanges } from '@provon/tasks/tasks';
import { taskProcessEnv } from './task-folders.js';

const gitProcess = promisify(execFile);
const GIT_TIMEOUT_MS = 30_000;
const MAX_CHANGED_FILES = 200;
const MAX_FILE_DIFF_BYTES = 48 * 1024;
const MAX_TOTAL_DIFF_BYTES = 160 * 1024;
const MAX_FOLDER_SCAN_FILES = 10_000;
const MAX_FOLDER_SCAN_DEPTH = 12;
const IGNORED_FOLDER_NAMES = new Set(['.git', 'node_modules']);

interface NumstatEntry {
  path: string;
  added: number | null;
  deleted: number | null;
}

interface FolderFileState {
  size: number;
  mtimeMs: number;
}

/**
 * A private working-tree snapshot whose objects live outside the user's repo,
 * or a plain file listing when the folder is not a Git work tree.
 */
export type TaskWorkspaceSnapshot =
  | {
      kind: 'git';
      /** Tree object SHA of the full working tree (tracked, untracked, and ignored-excluded). */
      tree: string;
      /** Git environment that can read this snapshot's objects plus the repository's. */
      env: NodeJS.ProcessEnv;
      /** Private object directory holding this snapshot's blobs and trees. */
      objectsDir: string;
      cleanup: () => Promise<void>;
    }
  | {
      kind: 'files';
      directory: string;
      files: Map<string, FolderFileState>;
      cleanup: () => Promise<void>;
    };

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

function gitBaseEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...taskProcessEnv(env),
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  };
}

function gitRunner(directory: string, env: NodeJS.ProcessEnv) {
  return async (args: string[], maxBuffer = 4 * 1024 * 1024): Promise<string> => {
    const { stdout } = await gitProcess(
      'git',
      ['-c', 'core.hooksPath=.git/hooks', '-c', 'submodule.recurse=false', ...args],
      { cwd: directory, env, timeout: GIT_TIMEOUT_MS, maxBuffer },
    );
    return stdout;
  };
}

type GitTaskWorkspaceSnapshot = Extract<TaskWorkspaceSnapshot, { kind: 'git' }>;

async function createSnapshot(input: {
  directory: string;
  env: NodeJS.ProcessEnv;
  alternateObjectsDirs?: readonly string[];
}): Promise<GitTaskWorkspaceSnapshot> {
  const env = gitBaseEnv(input.env);
  const git = gitRunner(input.directory, env);
  const [indexPath, objectsPath] = await Promise.all([
    git(['rev-parse', '--git-path', 'index']),
    git(['rev-parse', '--git-path', 'objects']),
  ]);
  const repositoryIndex = resolve(input.directory, indexPath.trim());
  const repositoryObjects = resolve(input.directory, objectsPath.trim());
  const scratch = await mkdtemp(join(tmpdir(), 'provon-task-changes-'));
  try {
    const objectsDir = join(scratch, 'objects');
    await mkdir(objectsDir, { recursive: true });
    const indexFile = join(scratch, 'index');
    await cp(repositoryIndex, indexFile).catch(() => undefined);
    const alternates = [...(input.alternateObjectsDirs ?? []), repositoryObjects].join(delimiter);
    const snapshotEnv: NodeJS.ProcessEnv = {
      ...env,
      GIT_INDEX_FILE: indexFile,
      GIT_OBJECT_DIRECTORY: objectsDir,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates,
    };
    const snapshotGit = gitRunner(input.directory, snapshotEnv);
    await snapshotGit(['add', '-A']);
    const tree = (await snapshotGit(['write-tree'])).trim();
    if (!tree) throw new Error('git write-tree returned no tree');
    return {
      kind: 'git',
      tree,
      env: snapshotEnv,
      objectsDir,
      cleanup: () => rm(scratch, { recursive: true, force: true }).catch(() => undefined),
    };
  } catch (error) {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function scanFolder(directory: string): Promise<Map<string, FolderFileState>> {
  const files = new Map<string, FolderFileState>();
  async function walk(current: string, depth: number): Promise<void> {
    if (depth > MAX_FOLDER_SCAN_DEPTH || files.size >= MAX_FOLDER_SCAN_FILES) return;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.size >= MAX_FOLDER_SCAN_FILES) return;
      if (IGNORED_FOLDER_NAMES.has(entry.name)) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const info = await lstat(full);
        files.set(relative(directory, full).split('\\').join('/'), {
          size: info.size,
          mtimeMs: info.mtimeMs,
        });
      } catch {
        // The file changed or vanished while scanning; the next scan sees it.
      }
    }
  }
  await walk(directory, 0);
  return files;
}

function diffFolderSnapshots(
  before: ReadonlyMap<string, FolderFileState>,
  after: ReadonlyMap<string, FolderFileState>,
): Omit<TaskChanges, 'cwd'> | undefined {
  const changed: { path: string; status: 'added' | 'modified' | 'deleted'; size?: number }[] = [];
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const prior = before.get(path);
    const next = after.get(path);
    if (!prior && next) {
      changed.push({ path, status: 'added', size: next.size });
    } else if (prior && !next) {
      changed.push({ path, status: 'deleted' });
    } else if (prior && next && (prior.size !== next.size || prior.mtimeMs !== next.mtimeMs)) {
      changed.push({ path, status: 'modified', size: next.size });
    }
  }
  if (changed.length === 0) return undefined;
  const files: TaskChangedFile[] = changed.slice(0, MAX_CHANGED_FILES).map((entry) => ({
    path: entry.path,
    added: 0,
    deleted: 0,
    status: entry.status,
    ...(entry.size !== undefined ? { size: entry.size } : {}),
  }));
  return { files, total: changed.length, added: 0, deleted: 0 };
}

/**
 * Captures the working tree as it is before an agent runs. A Git work tree is
 * snapshotted through a private index and object directory (never touching the
 * user's index or object database); any other folder is recorded as a plain
 * file listing so document, image and video tasks report their files too.
 */
export async function captureTaskWorkspaceSnapshot(input: {
  directory: string;
  env: NodeJS.ProcessEnv;
}): Promise<TaskWorkspaceSnapshot | null> {
  try {
    return await createSnapshot(input);
  } catch {
    try {
      const directory = resolve(input.directory);
      return {
        kind: 'files',
        directory,
        files: await scanFolder(directory),
        cleanup: async () => undefined,
      };
    } catch {
      return null;
    }
  }
}

async function buildTaskChanges(
  git: (args: string[], maxBuffer?: number) => Promise<string>,
  revisions: readonly string[],
): Promise<Omit<TaskChanges, 'cwd'> | undefined> {
  let numstat: string;
  try {
    numstat = await git(['diff', '--numstat', '-z', '--no-renames', ...revisions, '--']);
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
      files.push({
        path: entry.path,
        added: fileAdded,
        deleted: fileDeleted,
        oversized: true,
      });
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
          ...revisions,
          '--',
          entry.path,
        ],
        MAX_FILE_DIFF_BYTES + 16 * 1024,
      );
      const bytes = Buffer.byteLength(diff, 'utf8');
      if (bytes > MAX_FILE_DIFF_BYTES || bytes > diffBudget) {
        files.push({
          path: entry.path,
          added: fileAdded,
          deleted: fileDeleted,
          oversized: true,
        });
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
        (error as NodeJS.ErrnoException | undefined)?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
      files.push({
        path: entry.path,
        added: fileAdded,
        deleted: fileDeleted,
        ...(oversized ? { oversized: true } : {}),
      });
    }
  }

  return {
    files,
    total: entries.length,
    added,
    deleted,
  };
}

/**
 * Work on a private copy of the repository index so marking untracked files
 * intent-to-add never touches the index in the user's own project folder. Used
 * only as the fallback when no pre-run working-tree snapshot was captured.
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
 * Collects the folder changes one task run produced.
 *
 * With a pre-run snapshot, the diff is between the working tree before the
 * agent started and the tree after it finished, so files that were already
 * modified or untracked before the task are not misreported as task output and
 * edits to already-dirty files contain only the task's delta. Without a
 * snapshot it falls back to diffing the working tree against the base commit.
 */
export async function collectTaskChanges(input: {
  directory: string;
  env: NodeJS.ProcessEnv;
  baseline?: TaskWorkspaceSnapshot | null;
  baseCommit?: string;
}): Promise<TaskChanges | undefined> {
  if (input.baseline?.kind === 'files') {
    const after = await scanFolder(input.baseline.directory);
    const changes = diffFolderSnapshots(input.baseline.files, after);
    return changes ? { cwd: input.baseline.directory, ...changes } : undefined;
  }
  const baseEnv = gitBaseEnv(input.env);
  if (input.baseline?.kind === 'git') {
    let after: GitTaskWorkspaceSnapshot | null = null;
    try {
      after = await createSnapshot({
        directory: input.directory,
        env: baseEnv,
        alternateObjectsDirs: [input.baseline.objectsDir],
      });
      if (after.tree === input.baseline.tree) return undefined;
      const git = gitRunner(input.directory, after.env);
      const changes = await buildTaskChanges(git, [input.baseline.tree, after.tree]);
      return changes ? { cwd: input.directory, ...changes } : undefined;
    } catch {
      // Fall through to the base-commit diff when the after snapshot fails.
    } finally {
      await after?.cleanup();
    }
  }
  if (!input.baseCommit) return undefined;

  const prepared = await prepareGitIndexEnv(input.directory, baseEnv);
  const git = gitRunner(input.directory, prepared.env);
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
    const changes = await buildTaskChanges(git, [input.baseCommit]);
    return changes ? { cwd: input.directory, ...changes } : undefined;
  } finally {
    await prepared.cleanup();
  }
}
