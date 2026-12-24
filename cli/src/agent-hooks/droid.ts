// Install Factory Droid hooks into `~/.factory/hooks.json` (global) or
// `<project>/.factory/hooks.json` (project). Droid's standalone hooks.json is
// keyed directly by event name (`{ PreToolUse: [...] }`); entries use Claude
// Code's matcher-group shape and `hookSpecificOutput.permissionDecision` on
// stdout, so guard and trace install independently through the shared helpers.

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

export interface DroidInstallOptions extends HookConfigOptions {
  /** Project-level install dir; omit for the global ~/.factory. */
  projectDir?: string;
}

export interface DroidInstallResult {
  target: 'droid';
  hooksPath: string;
  scope: 'global' | 'project';
  /** Project hooks file is already git-tracked; .gitignore cannot hide the key. */
  secretFileTracked?: boolean;
  /** A pre-existing unparseable hooks file was preserved at this backup path. */
  configBackup?: string | null;
}

function factoryHome(): string {
  const configured = process.env.FACTORY_HOME?.trim();
  return configured && path.isAbsolute(configured)
    ? configured
    : path.join(os.homedir(), '.factory');
}

/** Droid hooks file: global `~/.factory/hooks.json`, project `<dir>/.factory/hooks.json`. */
export function droidHooksPath(projectDir?: string): string {
  return path.join(projectDir ? path.join(projectDir, '.factory') : factoryHome(), 'hooks.json');
}

/** Whether Droid's global config directory exists (never a project-level one). */
export function droidConfigPresent(): boolean {
  try {
    return fs.existsSync(path.dirname(droidHooksPath()));
  } catch {
    return false;
  }
}

export function installDroidHooks(
  opts: DroidInstallOptions,
  component: HookComponent,
): DroidInstallResult {
  const hooksPath = droidHooksPath(opts.projectDir);
  const config = readJsonObject(hooksPath);
  const existingHooks = readHookEvents(config, []);
  const env =
    component === 'guard' ? guardHookConfigEnv(opts) : traceHookConfigEnv(existingHooks, opts);
  const command = (event: string) => buildHookInvokeCommand(env, 'droid', event);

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
          Stop: [
            {
              hooks: [
                {
                  type: 'command',
                  command: command('stop'),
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
                  command: command('subagentStop'),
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
                  command: command('preCompact'),
                  timeout: 15,
                },
              ],
            },
          ],
          SessionStart: [
            {
              hooks: [
                {
                  type: 'command',
                  command: command('sessionStart'),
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
                  command: command('sessionEnd'),
                  timeout: 30,
                },
              ],
            },
          ],
        };

  const merged = mergeHookEvents(existingHooks, additions, componentReplacePredicate(component));
  const configBackup = writeJsonAndTouch(hooksPath, merged);

  if (opts.projectDir) ensureGitignore(opts.projectDir, '.factory');

  return {
    target: 'droid',
    hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    configBackup,
    ...(opts.projectDir ? { secretFileTracked: isGitTracked(opts.projectDir, hooksPath) } : {}),
  };
}

/** Remove Provon hooks of one component from Droid's hooks.json. */
export function uninstallDroidHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const hooksPath = droidHooksPath(opts.projectDir);
  if (!fs.existsSync(hooksPath)) {
    return {
      target: 'droid',
      path: hooksPath,
      scope: opts.projectDir ? 'project' : 'global',
      existed: false,
      removed: 0,
    };
  }
  const config = readJsonObject(hooksPath);
  const existingHooks = readHookEvents(config, []);
  const { events, removed } = removeOwnedHooksFromEvents(
    existingHooks,
    isComponentCommand(component),
  );
  if (removed > 0) {
    if (Object.keys(events).length === 0) fs.unlinkSync(hooksPath);
    else writeJsonAndTouch(hooksPath, events);
  }
  return {
    target: 'droid',
    path: hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    existed: true,
    removed,
  };
}
