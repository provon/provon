// Install MiniMax Code (`mcode`) hooks into the user hooks file
// `~/.minimax/hooks.json` (`$MINIMAX_DATA_DIR` / `$MAVIS_DATA_DIR`) or the
// workspace `<project>/.minimax/hooks.json`.
//
// The document is `{ "enabled": true, "hooks": { "<Event>": [ { matcher?,
// hooks: [ { type: "command", command, timeout } ] } ] } }`. User hooks only run
// while the top-level `enabled` flag is true; workspace hooks additionally need
// to be enabled per project inside MiniMax Code. Handler timeouts are limited
// to 1-10 seconds and tool matchers must use MiniMax native names or `*`.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildHookInvokeCommand,
  componentReplacePredicate,
  ensureGitignore,
  guardHookConfigEnv,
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

const MAX_HANDLER_TIMEOUT_SECONDS = 10;

export interface MinimaxInstallOptions extends HookConfigOptions {
  /** Project-level install dir; omit for the global data directory. */
  projectDir?: string;
}

export interface MinimaxInstallResult {
  target: 'minimax';
  hooksPath: string;
  scope: 'global' | 'project';
  notice?: string;
  /** Project hooks file is already git-tracked; .gitignore cannot hide the key. */
  secretFileTracked?: boolean;
  /** A pre-existing unparseable hooks file was preserved at this backup path. */
  configBackup?: string | null;
}

function minimaxDataDir(): string {
  const configured = process.env.MINIMAX_DATA_DIR?.trim() || process.env.MAVIS_DATA_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(os.homedir(), '.minimax');
}

/** MiniMax hooks file: global `<dataDir>/hooks.json`, project `<dir>/.minimax/hooks.json`. */
export function minimaxHooksPath(projectDir?: string): string {
  return projectDir
    ? path.join(projectDir, '.minimax', 'hooks.json')
    : path.join(minimaxDataDir(), 'hooks.json');
}

/** Whether MiniMax's global data directory exists. */
export function minimaxConfigPresent(): boolean {
  try {
    return fs.existsSync(minimaxDataDir()) || fs.existsSync(path.join(os.homedir(), '.minimax'));
  } catch {
    return false;
  }
}

function hookToken(eventName: string): string {
  return eventName.length > 0 ? `${eventName[0]!.toLowerCase()}${eventName.slice(1)}` : eventName;
}

interface MinimaxHookEvent {
  name: string;
  timeout: number;
  matcher?: string;
}

function minimaxEntry(event: MinimaxHookEvent, command: string): HookEntry {
  const entry = {
    hooks: [
      {
        type: 'command',
        command,
        timeout: Math.min(event.timeout, MAX_HANDLER_TIMEOUT_SECONDS),
      },
    ],
  };
  return event.matcher === undefined
    ? (entry as HookEntry)
    : ({ ...entry, matcher: event.matcher } as HookEntry);
}

const MINIMAX_TRACE_EVENTS: readonly MinimaxHookEvent[] = [
  { name: 'SessionStart', timeout: 10 },
  { name: 'PostToolUse', timeout: 10, matcher: '*' },
  { name: 'SubagentStop', timeout: 10 },
  { name: 'Stop', timeout: 10 },
  { name: 'PreCompact', timeout: 10 },
  { name: 'PostCompact', timeout: 10 },
  { name: 'SessionEnd', timeout: 10 },
];

const MINIMAX_MEMORY_RECALL: MinimaxHookEvent = { name: 'UserPromptSubmit', timeout: 10 };

export function installMinimaxHooks(
  opts: MinimaxInstallOptions,
  component: HookComponent,
): MinimaxInstallResult {
  const hooksPath = minimaxHooksPath(opts.projectDir);
  const config = readJsonObject(hooksPath);
  const existingEvents = readHookEvents(config);
  const env =
    component === 'guard' ? guardHookConfigEnv(opts) : traceHookConfigEnv(existingEvents, opts);
  const invoke = (event: string) => buildHookInvokeCommand(env, 'minimax', hookToken(event));

  const additions: Record<string, HookEntry[]> = {};
  if (component === 'guard') {
    const guardEvent: MinimaxHookEvent = { name: 'PreToolUse', timeout: 10, matcher: '*' };
    additions[guardEvent.name] = [minimaxEntry(guardEvent, invoke(guardEvent.name))];
  } else {
    for (const event of MINIMAX_TRACE_EVENTS) {
      additions[event.name] = [minimaxEntry(event, invoke(event.name))];
    }
    additions[MINIMAX_MEMORY_RECALL.name] =
      opts.memoryMode === 'inject'
        ? [minimaxEntry(MINIMAX_MEMORY_RECALL, invoke(MINIMAX_MEMORY_RECALL.name))]
        : [];
  }

  const merged = mergeHookEvents(existingEvents, additions, componentReplacePredicate(component));
  for (const [event, entries] of Object.entries(merged)) {
    if (Array.isArray(entries) && entries.length === 0) delete merged[event];
  }
  config.enabled = true;
  config.hooks = merged;
  const configBackup = writeJsonAndTouch(hooksPath, config);

  if (opts.projectDir) ensureGitignore(opts.projectDir, '.minimax');

  return {
    target: 'minimax',
    hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    ...(opts.projectDir
      ? {
          notice:
            'MiniMax Code workspace hooks require enabling the workspace and hook in MiniMax Code hook settings before they run.',
        }
      : {}),
    configBackup,
    ...(opts.projectDir ? { secretFileTracked: isGitTracked(opts.projectDir, hooksPath) } : {}),
  };
}

export function uninstallMinimaxHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const hooksPath = minimaxHooksPath(opts.projectDir);
  if (!fs.existsSync(hooksPath)) {
    return {
      target: 'minimax',
      path: hooksPath,
      scope: opts.projectDir ? 'project' : 'global',
      existed: false,
      removed: 0,
    };
  }
  const config = readJsonObject(hooksPath);
  const existingEvents = readHookEvents(config);
  const { events, removed } = removeOwnedHooksFromEvents(
    existingEvents,
    componentReplacePredicate(component),
  );
  if (removed > 0) {
    const others = Object.keys(config).filter((key) => key !== 'hooks' && key !== 'enabled');
    if (Object.keys(events).length === 0 && others.length === 0) {
      fs.unlinkSync(hooksPath);
    } else {
      config.hooks = events;
      writeJsonAndTouch(hooksPath, config);
    }
  }
  return {
    target: 'minimax',
    path: hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    existed: true,
    removed,
  };
}
