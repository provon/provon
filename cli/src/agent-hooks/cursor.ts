// Install Cursor CLI (`agent` / `cursor-agent`) and Cursor IDE hooks:
// synchronous `preToolUse` guard decisions and/or `stop` / `sessionEnd` trace
// capture. Guard and trace install independently.
//
// Cursor reads `hooks.json` from the user level (`~/.cursor/hooks.json`, shared
// with the Cursor IDE) and the project level (`<project>/.cursor/hooks.json`):
//
//   {
//     "version": 1,
//     "hooks": {
//       "stop":       [{ "command": "…", "timeout": 30 }],
//       "sessionEnd": [{ "command": "…" }]
//     }
//   }
//
// Events are camelCase and each entry IS its handler (no `matcher`/`hooks[]`
// wrapper — the same flat layout), so the shared merge helpers treat a handler
// object as its own single hook (entryHooks) and install / uninstall / --append
// all work through the common code path at the default `hooks` events map.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_EVENTS_PATH,
  buildHookInvokeCommand,
  componentReplacePredicate,
  ensureGitignore,
  guardHookConfigEnv,
  isComponentCommand,
  isGitTracked,
  mergeHookEvents,
  readHookEvents,
  readJsonObject,
  traceHookConfigEnv,
  uninstallHooksFromFile,
  writeJsonAndTouch,
  type HookComponent,
  type HookConfigOptions,
  type HookEntry,
  type UninstallResult,
} from './merge.js';

export interface CursorInstallOptions extends HookConfigOptions {
  /** Project-level install dir; omit for the user-level ~/.cursor/hooks.json. */
  projectDir?: string;
}

export interface CursorInstallResult {
  target: 'cursor';
  hooksPath: string;
  scope: 'global' | 'project';
  /** Human guidance the caller surfaces. */
  notices: string[];
  /** Project hooks file is already git-tracked; .gitignore cannot hide the key. */
  secretFileTracked?: boolean;
  /** A pre-existing unparseable hooks file was preserved at this backup path. */
  configBackup?: string | null;
}

/** Cursor's user data dir (`~/.cursor`). */
function cursorHome(): string {
  return path.join(os.homedir(), '.cursor');
}

/** The hooks file we write: user `~/.cursor/hooks.json`, project `<dir>/.cursor/hooks.json`. */
export function cursorHooksPath(projectDir?: string): string {
  return projectDir
    ? path.join(projectDir, '.cursor', 'hooks.json')
    : path.join(cursorHome(), 'hooks.json');
}

/**
 * Whether either Cursor runtime's footprint exists. Always checks the global
 * locations, never a project-level hooks directory. Command detection for
 * `cursor-agent` / `agent` is added by the install-hooks caller.
 */
export function cursorConfigPresent(): boolean {
  try {
    return (
      fs.existsSync(path.join(cursorHome(), 'cli-config.json')) ||
      fs.existsSync(path.join(cursorHome(), 'chats')) ||
      fs.existsSync(path.join(cursorHome(), 'hooks.json'))
    );
  } catch {
    return false;
  }
}

export function installCursorHooks(
  opts: CursorInstallOptions,
  component: HookComponent,
): CursorInstallResult {
  const hooksPath = cursorHooksPath(opts.projectDir);

  const config = readJsonObject(hooksPath);
  const existingHooks = readHookEvents(config, DEFAULT_EVENTS_PATH);
  const env =
    component === 'guard' ? guardHookConfigEnv(opts) : traceHookConfigEnv(existingHooks, opts);

  // Per-turn memory recall maps to Cursor's native beforeSubmitPrompt event.
  // Empty in off mode so the merge prunes a previously installed recall hook.
  const beforeSubmitPrompt: HookEntry[] =
    component === 'trace' && opts.memoryMode === 'inject'
      ? [
          {
            type: 'command',
            command: buildHookInvokeCommand(env, 'cursor', 'beforeSubmitPrompt'),
            timeout: 10,
          } as unknown as HookEntry,
        ]
      : [];

  const additions: Record<string, HookEntry[]> =
    component === 'guard'
      ? {
          // Flat handler entries — each entry IS its single hook (no matcher/hooks wrapper).
          preToolUse: [
            {
              command: buildHookInvokeCommand(env, 'cursor', 'preToolUse'),
              timeout: 10,
            } as unknown as HookEntry,
          ],
        }
      : {
          postToolUse: [
            {
              type: 'command',
              command: buildHookInvokeCommand(env, 'cursor', 'postToolUse'),
              timeout: 30,
            } as unknown as HookEntry,
          ],
          postToolUseFailure: [
            {
              type: 'command',
              command: buildHookInvokeCommand(env, 'cursor', 'postToolUseFailure'),
              timeout: 30,
            } as unknown as HookEntry,
          ],
          stop: [
            {
              type: 'command',
              command: buildHookInvokeCommand(env, 'cursor', 'stop'),
              timeout: 30,
            } as unknown as HookEntry,
          ],
          subagentStop: [
            {
              type: 'command',
              command: buildHookInvokeCommand(env, 'cursor', 'subagentStop'),
              timeout: 30,
            } as unknown as HookEntry,
          ],
          preCompact: [
            {
              type: 'command',
              command: buildHookInvokeCommand(env, 'cursor', 'preCompact'),
              timeout: 15,
            } as unknown as HookEntry,
          ],
          sessionStart: [
            {
              type: 'command',
              command: buildHookInvokeCommand(env, 'cursor', 'sessionStart'),
              timeout: 10,
            } as unknown as HookEntry,
          ],
          // Empty when memory is off; the merge then prunes a prior recall hook.
          beforeSubmitPrompt,
          sessionEnd: [
            {
              type: 'command',
              command: buildHookInvokeCommand(env, 'cursor', 'sessionEnd'),
              timeout: 30,
            } as unknown as HookEntry,
          ],
        };

  const mergedHooks = mergeHookEvents(
    existingHooks,
    additions,
    componentReplacePredicate(component),
  );
  // Drop the empty recall event key after a memory-off mode switch.
  if (mergedHooks.beforeSubmitPrompt && mergedHooks.beforeSubmitPrompt.length === 0) {
    delete mergedHooks.beforeSubmitPrompt;
  }
  config.hooks = mergedHooks;
  config.version = config.version ?? 1;
  const configBackup = writeJsonAndTouch(hooksPath, config);

  if (opts.projectDir) ensureGitignore(opts.projectDir, '.cursor');

  return {
    target: 'cursor',
    hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    notices: [],
    configBackup,
    ...(opts.projectDir ? { secretFileTracked: isGitTracked(opts.projectDir, hooksPath) } : {}),
  };
}

/** Remove Provon hooks of one component from Cursor's hooks.json. */
export function uninstallCursorHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const hooksPath = cursorHooksPath(opts.projectDir);
  const { existed, removed } = uninstallHooksFromFile(hooksPath, isComponentCommand(component));
  return {
    target: 'cursor',
    path: hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    existed,
    removed,
  };
}
