// Install Claude Code hooks into settings.json: a synchronous PreToolUse guard
// decision and/or asynchronous PostToolUse/Stop trace capture. Guard and trace
// install independently; each component replaces only its own entries.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildHookInvokeCommand,
  componentReplacePredicate,
  ensureGitignore,
  guardHookConfigEnv,
  isComponentCommand,
  isGitTracked,
  mergeHookEvents,
  readJsonObject,
  traceHookConfigEnv,
  uninstallHooksFromFile,
  writeJsonAndTouch,
  type HookComponent,
  type HookConfigOptions,
  type HookEntry,
  type UninstallResult,
} from './merge.js';

export interface ClaudeInstallOptions extends HookConfigOptions {
  /** Project-level install dir; omit for the global ~/.claude. */
  projectDir?: string;
}

export interface ClaudeInstallResult {
  target: 'claude';
  settingsPath: string;
  scope: 'global' | 'project';
  /** Project settings file is already git-tracked; .gitignore cannot hide the key. */
  secretFileTracked?: boolean;
  /** A pre-existing unparseable settings file was preserved at this backup path. */
  configBackup?: string | null;
}

/** Claude settings file: global `~/.claude/settings.json`, project `<dir>/.claude/settings.json`. */
export function claudeSettingsPath(projectDir?: string): string {
  const claudeDir = projectDir
    ? path.join(projectDir, '.claude')
    : path.join(os.homedir(), '.claude');
  return path.join(claudeDir, 'settings.json');
}

/**
 * Whether Claude Code's global config location exists — the `~/.claude` dir
 * install-hooks writes settings.json into, that settings.json itself, or the
 * top-level `~/.claude.json`. Always the GLOBAL location, never a `--project-dir`
 * one: `<repo>/.claude` is a checked-in repo convention, not evidence that this
 * machine has Claude. ORed with `which claude` by the install-hooks gate.
 */
export function claudeConfigPresent(): boolean {
  try {
    const settings = claudeSettingsPath();
    return (
      fs.existsSync(path.dirname(settings)) ||
      fs.existsSync(settings) ||
      fs.existsSync(path.join(os.homedir(), '.claude.json'))
    );
  } catch {
    return false;
  }
}

export function installClaudeHooks(
  opts: ClaudeInstallOptions,
  component: HookComponent,
): ClaudeInstallResult {
  const settingsPath = claudeSettingsPath(opts.projectDir);

  const settings = readJsonObject(settingsPath);
  const existingHooks = (settings.hooks as Record<string, HookEntry[]>) ?? {};
  // Trace config carries every reporting target (--append grows its array), so it
  // is derived from what the file already holds. Guard config is a fresh target.
  const env =
    component === 'guard' ? guardHookConfigEnv(opts) : traceHookConfigEnv(existingHooks, opts);

  // Per-turn memory recall is a memory feature: register UserPromptSubmit only
  // in inject mode. An empty entry list on the off path still goes through the
  // merge so a previously installed recall command is pruned on mode switch.
  const userPromptSubmit: HookEntry[] =
    component === 'trace' && opts.memoryMode === 'inject'
      ? [
          {
            matcher: '*',
            hooks: [
              {
                type: 'command',
                command: buildHookInvokeCommand(env, 'claude', 'userPromptSubmit'),
                timeout: 10,
              },
            ],
          },
        ]
      : [];

  const additions: Record<string, HookEntry[]> =
    component === 'guard'
      ? {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'claude', 'preToolUse'),
                  timeout: 10,
                },
              ],
            },
          ],
        }
      : {
          PostToolUse: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'claude', 'postToolUse'),
                  async: true,
                  timeout: 30,
                },
              ],
            },
          ],
          Stop: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'claude', 'stop'),
                  async: true,
                  timeout: 30,
                },
              ],
            },
          ],
          SubagentStop: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'claude', 'subagentStop'),
                  async: true,
                  timeout: 30,
                },
              ],
            },
          ],
          PreCompact: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'claude', 'preCompact'),
                  timeout: 15,
                },
              ],
            },
          ],
          SessionStart: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'claude', 'sessionStart'),
                  timeout: 10,
                },
              ],
            },
          ],
          // Empty when memory is off; the merge then prunes a prior recall hook.
          UserPromptSubmit: userPromptSubmit,
          SessionEnd: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'claude', 'sessionEnd'),
                  timeout: 30,
                },
              ],
            },
          ],
        };

  const mergedHooks = mergeHookEvents(
    existingHooks,
    additions,
    componentReplacePredicate(component),
  );
  // A mode switch to memory off prunes our recall command; drop the now-empty
  // event key so the settings file keeps no stale `UserPromptSubmit: []`.
  if (mergedHooks.UserPromptSubmit && mergedHooks.UserPromptSubmit.length === 0) {
    delete mergedHooks.UserPromptSubmit;
  }
  settings.hooks = mergedHooks;
  const configBackup = writeJsonAndTouch(settingsPath, settings);

  if (opts.projectDir) {
    ensureGitignore(opts.projectDir, '.claude');
  }

  return {
    target: 'claude',
    settingsPath,
    scope: opts.projectDir ? 'project' : 'global',
    configBackup,
    ...(opts.projectDir ? { secretFileTracked: isGitTracked(opts.projectDir, settingsPath) } : {}),
  };
}

/** Remove Provon hooks of one component from Claude's settings.json. */
export function uninstallClaudeHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const settingsPath = claudeSettingsPath(opts.projectDir);
  const { existed, removed } = uninstallHooksFromFile(settingsPath, isComponentCommand(component));
  return {
    target: 'claude',
    path: settingsPath,
    scope: opts.projectDir ? 'project' : 'global',
    existed,
    removed,
  };
}
