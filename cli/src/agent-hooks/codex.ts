// Install Codex hooks into ~/.codex/hooks.json: a synchronous PreToolUse guard
// decision and/or PostToolUse/Stop trace capture. Codex hooks have no `async`
// field. Guard and trace install independently and each replaces only its own
// entries; idempotent via the entry command.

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
import { syncCodexTrustState } from './codex-trust.js';

export interface CodexInstallOptions extends HookConfigOptions {
  projectDir?: string;
}

export interface CodexInstallResult {
  target: 'codex';
  hooksPath: string;
  scope: 'global' | 'project';
  /** Project hooks file is already git-tracked; .gitignore cannot hide the key. */
  secretFileTracked?: boolean;
  /** A pre-existing unparseable hooks file was preserved at this backup path. */
  configBackup?: string | null;
}

/** Codex hooks file: global `~/.codex/hooks.json`, project `<dir>/.codex/hooks.json`. */
export function codexHooksPath(projectDir?: string): string {
  const codexDir = projectDir ? path.join(projectDir, '.codex') : path.join(os.homedir(), '.codex');
  return path.join(codexDir, 'hooks.json');
}

/**
 * Whether Codex's global config location exists — the `~/.codex` dir install-hooks
 * writes hooks.json into, or that hooks.json itself. Always the GLOBAL location,
 * never a `--project-dir` one. ORed with `which codex` by the install-hooks gate.
 */
export function codexConfigPresent(): boolean {
  try {
    const hooks = codexHooksPath();
    return fs.existsSync(path.dirname(hooks)) || fs.existsSync(hooks);
  } catch {
    return false;
  }
}

export function installCodexHooks(
  opts: CodexInstallOptions,
  component: HookComponent,
): CodexInstallResult {
  const hooksPath = codexHooksPath(opts.projectDir);

  const config = readJsonObject(hooksPath);
  const existingHooks = (config.hooks as Record<string, HookEntry[]>) ?? {};
  const env =
    component === 'guard' ? guardHookConfigEnv(opts) : traceHookConfigEnv(existingHooks, opts);

  const additions: Record<string, HookEntry[]> =
    component === 'guard'
      ? {
          PreToolUse: [
            {
              matcher: '.*',
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'codex', 'preToolUse'),
                  timeout: 10,
                },
              ],
            },
          ],
        }
      : {
          PostToolUse: [
            {
              matcher: '.*',
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'codex', 'postToolUse'),
                  timeout: 30,
                },
              ],
            },
          ],
          Stop: [
            {
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'codex', 'stop'),
                  timeout: 30,
                },
              ],
            },
          ],
          SubagentStop: [
            {
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'codex', 'subagentStop'),
                  timeout: 30,
                },
              ],
            },
          ],
          PreCompact: [
            {
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'codex', 'preCompact'),
                  timeout: 15,
                },
              ],
            },
          ],
          PostCompact: [
            {
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'codex', 'postCompact'),
                  timeout: 30,
                },
              ],
            },
          ],
          SessionStart: [
            {
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'codex', 'sessionStart'),
                  timeout: 10,
                },
              ],
            },
          ],
          SessionEnd: [
            {
              hooks: [
                {
                  type: 'command',
                  command: buildHookInvokeCommand(env, 'codex', 'sessionEnd'),
                  timeout: 30,
                },
              ],
            },
          ],
        };

  config.hooks = mergeHookEvents(existingHooks, additions, componentReplacePredicate(component));
  // Trust state must land in config.toml BEFORE hooks.json hits disk, or Codex
  // parks the new commands as pending and the user has to click trust manually.
  syncCodexTrustState(hooksPath, config.hooks as Record<string, HookEntry[]>);
  const configBackup = writeJsonAndTouch(hooksPath, config);

  if (opts.projectDir) ensureGitignore(opts.projectDir, '.codex');

  return {
    target: 'codex',
    hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    configBackup,
    ...(opts.projectDir ? { secretFileTracked: isGitTracked(opts.projectDir, hooksPath) } : {}),
  };
}

/** Remove Provon hooks of one component from Codex's hooks.json. */
export function uninstallCodexHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const hooksPath = codexHooksPath(opts.projectDir);
  const { existed, removed } = uninstallHooksFromFile(hooksPath, isComponentCommand(component));
  // Re-sync trust state from what remains so the other component's hooks stay
  // trusted and the removed ones lose their stale hashes.
  if (existed) {
    try {
      const remaining = readHookEvents(readJsonObject(hooksPath), DEFAULT_EVENTS_PATH);
      syncCodexTrustState(hooksPath, remaining);
    } catch {
      /* trust sync is best-effort */
    }
  }
  return {
    target: 'codex',
    path: hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    existed,
    removed,
  };
}
