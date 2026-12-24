// Install GitHub Copilot CLI hooks into a Provon-owned file:
// global `~/.copilot/hooks/provon.json` (or `$COPILOT_HOME/hooks/provon.json`)
// and project `<dir>/.github/hooks/provon.json`.
//
// Copilot loads every `*.json` under those hooks directories. Each file has
// `{ "version": 1, "hooks": { "<event>": [{ "type": "command", "bash": "…",
// "timeoutSec": 10 }] } }`; entries are flat handlers (no matcher groups).
// PreToolUse reads camelCase fields (`toolName`, `toolArgs`, `sessionId`) and
// answers with a bare `{ permissionDecision, permissionDecisionReason }`.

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
  readHookEvents,
  readJsonObject,
  removeOwnedHooksFromEvents,
  traceHookConfigEnv,
  writeJsonAndTouch,
  type HookComponent,
  type HookConfigOptions,
  type HookEntry,
  type UninstallResult,
} from './merge.js';

const HOOKS_FILE_NAME = 'provon.json';

export interface CopilotInstallOptions extends HookConfigOptions {
  /** Project-level install dir; omit for the global ~/.copilot/hooks. */
  projectDir?: string;
}

export interface CopilotInstallResult {
  target: 'copilot';
  hooksPath: string;
  scope: 'global' | 'project';
  /** Project hooks file is already git-tracked; .gitignore cannot hide the key. */
  secretFileTracked?: boolean;
  /** A pre-existing unparseable hooks file was preserved at this backup path. */
  configBackup?: string | null;
}

function copilotHome(): string {
  const configured = process.env.COPILOT_HOME?.trim();
  return configured && path.isAbsolute(configured)
    ? configured
    : path.join(os.homedir(), '.copilot');
}

/** Copilot hooks file: global `~/.copilot/hooks/provon.json`, project `<dir>/.github/hooks/provon.json`. */
export function copilotHooksPath(projectDir?: string): string {
  return projectDir
    ? path.join(projectDir, '.github', 'hooks', HOOKS_FILE_NAME)
    : path.join(copilotHome(), 'hooks', HOOKS_FILE_NAME);
}

/** Whether Copilot CLI's global config location exists (never a project-level one). */
export function copilotConfigPresent(): boolean {
  try {
    return fs.existsSync(copilotHome());
  } catch {
    return false;
  }
}

function copilotEntry(command: string, timeoutSec: number): HookEntry {
  return { type: 'command', bash: command, timeoutSec } as unknown as HookEntry;
}

export function installCopilotHooks(
  opts: CopilotInstallOptions,
  component: HookComponent,
): CopilotInstallResult {
  const hooksPath = copilotHooksPath(opts.projectDir);
  const config = readJsonObject(hooksPath);
  const existingHooks = readHookEvents(config);
  const env =
    component === 'guard' ? guardHookConfigEnv(opts) : traceHookConfigEnv(existingHooks, opts);
  const command = (event: string) => buildHookInvokeCommand(env, 'copilot', event);

  const additions: Record<string, HookEntry[]> =
    component === 'guard'
      ? {
          preToolUse: [copilotEntry(command('preToolUse'), 10)],
        }
      : {
          postToolUse: [copilotEntry(command('postToolUse'), 30)],
          postToolUseFailure: [copilotEntry(command('postToolUseFailure'), 30)],
          agentStop: [copilotEntry(command('agentStop'), 30)],
          subagentStop: [copilotEntry(command('subagentStop'), 30)],
          preCompact: [copilotEntry(command('preCompact'), 15)],
          sessionStart: [copilotEntry(command('sessionStart'), 10)],
          sessionEnd: [copilotEntry(command('sessionEnd'), 30)],
        };

  const merged = mergeHookEvents(existingHooks, additions, componentReplacePredicate(component));
  config.hooks = merged;
  config.version = config.version ?? 1;
  const configBackup = writeJsonAndTouch(hooksPath, config);

  if (opts.projectDir) ensureGitignore(opts.projectDir, '.github/hooks/provon.json');

  return {
    target: 'copilot',
    hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    configBackup,
    ...(opts.projectDir ? { secretFileTracked: isGitTracked(opts.projectDir, hooksPath) } : {}),
  };
}

/** Remove Provon hooks of one component from Copilot's hooks file. */
export function uninstallCopilotHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const hooksPath = copilotHooksPath(opts.projectDir);
  const { existed, removed } = uninstallCopilotFile(hooksPath, component);
  return {
    target: 'copilot',
    path: hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    existed,
    removed,
  };
}

function uninstallCopilotFile(
  hooksPath: string,
  component: HookComponent,
): { existed: boolean; removed: number } {
  if (!fs.existsSync(hooksPath)) return { existed: false, removed: 0 };
  const config = readJsonObject(hooksPath);
  const hooks = readHookEvents(config);
  const { events, removed } = removeOwnedHooksFromEvents(hooks, isComponentCommand(component));
  if (removed > 0) {
    if (Object.keys(events).length === 0) fs.unlinkSync(hooksPath);
    else {
      config.hooks = events;
      writeJsonAndTouch(hooksPath, config);
    }
  }
  return { existed: true, removed };
}
