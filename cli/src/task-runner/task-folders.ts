import { execFile } from 'node:child_process';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  MAX_TASK_SOURCE_FOLDERS,
  primaryTaskSourceFolder,
  type TaskSourceFolder,
} from '@provon/tasks/tasks';

const gitProcess = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;
const GIT_WORKSPACE_ENV = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
];

export function taskProcessEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key, value]) =>
        value !== undefined && !key.startsWith('PROVON_') && !GIT_WORKSPACE_ENV.includes(key),
    ),
  );
}

export interface ResolvedTaskSourceFolders {
  primaryDir: string;
  folders: TaskSourceFolder[];
}

/** Per-task folder a runner uses when the project binds no folder to this computer. */
export function taskWorkspaceDir(tasksDir: string, taskId: string): string {
  return resolve(tasksDir, 'workspaces', taskId);
}

/** Expand a leading `~` against the runner's home directory. */
function expandHome(path: string, env: NodeJS.ProcessEnv): string {
  if (path !== '~' && !path.startsWith('~/') && !path.startsWith('~\\')) return path;
  const home = env['HOME']?.trim() || homedir();
  return path === '~' ? home : resolve(home, path.slice(2));
}

/**
 * Resolve the folders a task is bound to on this computer. A task without
 * folders runs in a persistent runner-managed workspace for that task, so
 * non-code tasks work without a project folder. Bound folders must exist as
 * directories and be absolute; the primary folder becomes the agent's working
 * directory.
 */
export async function resolveTaskSourceFolders(input: {
  folders: readonly TaskSourceFolder[];
  env: NodeJS.ProcessEnv;
  fallbackDir?: string;
}): Promise<ResolvedTaskSourceFolders> {
  if (input.folders.length === 0) {
    if (!input.fallbackDir) throw new Error('This task has no working folder.');
    const workspace = resolve(input.fallbackDir);
    await mkdirFolder(workspace);
    return { primaryDir: workspace, folders: [] };
  }
  if (input.folders.length > MAX_TASK_SOURCE_FOLDERS) {
    throw new Error('This task has too many folders.');
  }
  if (!primaryTaskSourceFolder(input.folders)) {
    throw new Error('This task has no primary folder.');
  }
  const folders: TaskSourceFolder[] = [];
  for (const folder of input.folders) {
    const path = expandHome(folder.path.trim(), input.env);
    if (!isAbsolute(path)) {
      throw new Error(`Folder ${folder.path} must be an absolute path on this computer.`);
    }
    let info;
    try {
      info = await stat(path);
    } catch {
      throw new Error(`Folder ${folder.path} is not available on this computer.`);
    }
    if (!info.isDirectory()) {
      throw new Error(`Folder ${folder.path} is not a directory.`);
    }
    folders.push({ path, primary: folder.primary });
  }
  return {
    primaryDir: folders.find((folder) => folder.primary)?.path ?? folders[0]!.path,
    folders,
  };
}

async function mkdirFolder(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
}

/**
 * Git is optional. When the primary folder is the root of a Git work tree,
 * return its HEAD commit so the runner can summarize the task's changes;
 * otherwise return null and the task simply has no change list.
 */
export async function captureGitBaseCommit(input: {
  directory: string;
  env: NodeJS.ProcessEnv;
}): Promise<string | null> {
  const env = { ...taskProcessEnv(input.env), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  const git = async (args: string[]): Promise<string | null> => {
    try {
      const { stdout } = await gitProcess('git', ['-c', 'core.hooksPath=.git/hooks', ...args], {
        cwd: input.directory,
        env,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
      });
      return stdout.trim() || null;
    } catch {
      return null;
    }
  };
  const [topLevel, head] = await Promise.all([
    git(['rev-parse', '--show-toplevel']),
    git(['rev-parse', 'HEAD']),
  ]);
  if (!topLevel || !head) return null;
  if (!(await sameRealPath(topLevel, input.directory))) return null;
  return head;
}

async function sameRealPath(left: string, right: string): Promise<boolean> {
  try {
    const [first, second] = await Promise.all([realpath(left), realpath(right)]);
    return first === second;
  } catch {
    return false;
  }
}
