// Install hooks for Antigravity's desktop app and CLI (`agy`) into the same `hooks.json`:
// global `~/.gemini/config/hooks.json` or project `<dir>/.agents/hooks.json`.
//
// Antigravity's hooks.json maps hook-set names to their event configurations
// (`{ "provon": { "enabled": true, "PreToolUse": [...], ... } }`). Provon owns
// only the `provon` set, so other tools' sets in the same file stay untouched.
// Tool events use matcher groups; lifecycle events take flat command handlers.
// Payloads and outputs are camelCase, and PreToolUse answers with
// `{ decision: "allow" | "deny" | "ask", reason }`.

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
  removeOwnedHooksFromEvents,
  traceHookConfigEnv,
  writeJsonAndTouch,
  type HookComponent,
  type HookConfigOptions,
  type HookEntry,
  type UninstallResult,
} from './merge.js';

export const ANTIGRAVITY_HOOK_SET = 'provon';

export interface AntigravityInstallOptions extends HookConfigOptions {
  /** Project-level install dir; omit for the global ~/.gemini/config. */
  projectDir?: string;
}

export interface AntigravityInstallResult {
  target: 'antigravity';
  hooksPath: string;
  scope: 'global' | 'project';
  /** Project hooks file is already git-tracked; .gitignore cannot hide the key. */
  secretFileTracked?: boolean;
  /** A pre-existing unparseable hooks file was preserved at this backup path. */
  configBackup?: string | null;
}

function geminiDir(): string {
  return path.join(os.homedir(), '.gemini');
}

/** Antigravity hooks file: global `~/.gemini/config/hooks.json`, project `<dir>/.agents/hooks.json`. */
export function antigravityHooksPath(projectDir?: string): string {
  return projectDir
    ? path.join(projectDir, '.agents', 'hooks.json')
    : path.join(geminiDir(), 'config', 'hooks.json');
}

/** Agent-specific data can remain after either executable is removed. */
export function antigravityConfigPresent(): boolean {
  return (
    fs.existsSync(path.join(geminiDir(), 'antigravity-cli')) ||
    fs.existsSync(path.join(geminiDir(), 'antigravity'))
  );
}

type HookSetRecord = Record<string, unknown>;

function hookSetEvents(hookSet: HookSetRecord | undefined): Record<string, HookEntry[]> {
  const events: Record<string, HookEntry[]> = {};
  if (!hookSet || typeof hookSet !== 'object' || Array.isArray(hookSet)) return events;
  for (const [key, value] of Object.entries(hookSet)) {
    if (Array.isArray(value)) events[key] = value as HookEntry[];
  }
  return events;
}

export function installAntigravityHooks(
  opts: AntigravityInstallOptions,
  component: HookComponent,
): AntigravityInstallResult {
  const hooksPath = antigravityHooksPath(opts.projectDir);
  const config = readJsonObject(hooksPath);
  const existingSet = config[ANTIGRAVITY_HOOK_SET] as HookSetRecord | undefined;
  const existingEvents = hookSetEvents(existingSet);
  const env =
    component === 'guard' ? guardHookConfigEnv(opts) : traceHookConfigEnv(existingEvents, opts);
  const command = (event: string) => buildHookInvokeCommand(env, 'antigravity', event);

  const additions: Record<string, HookEntry[]> =
    component === 'guard'
      ? {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: command('preToolUse'),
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
                  command: command('postToolUse'),
                  timeout: 30,
                },
              ],
            },
          ],
          SessionStart: [
            {
              type: 'command',
              command: command('sessionStart'),
              timeout: 10,
            } as unknown as HookEntry,
          ],
          Stop: [
            {
              type: 'command',
              command: command('stop'),
              timeout: 30,
            } as unknown as HookEntry,
          ],
        };

  const merged = mergeHookEvents(existingEvents, additions, componentReplacePredicate(component));
  for (const [event, entries] of Object.entries(merged)) {
    if (entries.length === 0) delete merged[event];
  }
  const nextSet: HookSetRecord = {
    ...(existingSet && typeof existingSet === 'object' && !Array.isArray(existingSet)
      ? existingSet
      : {}),
    ...merged,
  };
  // Drop stale keys from the previous set shape that were not event arrays.
  for (const key of Object.keys(nextSet)) {
    if (!Array.isArray(nextSet[key]) && key !== 'enabled') delete nextSet[key];
  }
  config[ANTIGRAVITY_HOOK_SET] = nextSet;
  const configBackup = writeJsonAndTouch(hooksPath, config);

  if (opts.projectDir) ensureGitignore(opts.projectDir, '.agents/hooks.json');

  return {
    target: 'antigravity',
    hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    configBackup,
    ...(opts.projectDir ? { secretFileTracked: isGitTracked(opts.projectDir, hooksPath) } : {}),
  };
}

/** Remove Provon hooks of one component from Antigravity's hooks.json. */
export function uninstallAntigravityHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const hooksPath = antigravityHooksPath(opts.projectDir);
  if (!fs.existsSync(hooksPath)) {
    return {
      target: 'antigravity',
      path: hooksPath,
      scope: opts.projectDir ? 'project' : 'global',
      existed: false,
      removed: 0,
    };
  }
  const config = readJsonObject(hooksPath);
  const existingSet = config[ANTIGRAVITY_HOOK_SET] as HookSetRecord | undefined;
  const existingEvents = hookSetEvents(existingSet);
  const { events, removed } = removeOwnedHooksFromEvents(
    existingEvents,
    isComponentCommand(component),
  );
  if (removed > 0) {
    if (Object.keys(events).length === 0) {
      delete config[ANTIGRAVITY_HOOK_SET];
    } else {
      config[ANTIGRAVITY_HOOK_SET] = {
        ...(existingSet && typeof existingSet === 'object' && !Array.isArray(existingSet)
          ? { enabled: existingSet.enabled }
          : {}),
        ...events,
      };
      if (
        config[ANTIGRAVITY_HOOK_SET] &&
        (config[ANTIGRAVITY_HOOK_SET] as HookSetRecord).enabled === undefined
      ) {
        delete (config[ANTIGRAVITY_HOOK_SET] as HookSetRecord).enabled;
      }
    }
    if (Object.keys(config).length === 0) fs.unlinkSync(hooksPath);
    else writeJsonAndTouch(hooksPath, config);
  }
  return {
    target: 'antigravity',
    path: hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    existed: true,
    removed,
  };
}
