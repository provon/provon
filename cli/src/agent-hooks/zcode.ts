// Install ZCode hooks into the global ZCode CLI config or
// `<project>/.zcode/config.json` (workspace; an existing `<project>/zcode.json`
// is edited in place). ZCode stores events under `hooks.events` using Claude
// Code's matcher-group shape and requires `hooks.enabled: true` for them to run.
// Workspace hooks additionally require review/trust inside ZCode.
//
// The official upstream CLI reads `~/.zcode/cli/config.json`, while
// `zcode-app-cli` patches the runtime filename to `~/.zcode/cli/setting.json`
// (config.json is migrated once on first run and never read again). Once
// setting.json exists it is the active global config; before that, installs
// target config.json so the first-run migration picks them up.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildHookInvokeCommand,
  componentReplacePredicate,
  ensureGitignore,
  guardHookConfigEnv,
  isGitTracked,
  isProvonOwnedCommand,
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

const EVENTS_PATH = ['hooks', 'events'] as const;

export interface ZcodeInstallOptions extends HookConfigOptions {
  /** Project-level install dir; omit for the global ~/.zcode/cli. */
  projectDir?: string;
}

export interface ZcodeInstallResult {
  target: 'zcode';
  hooksPath: string;
  scope: 'global' | 'project';
  /** Project hooks file is already git-tracked; .gitignore cannot hide the key. */
  secretFileTracked?: boolean;
  /** A pre-existing unparseable config was preserved at this backup path. */
  configBackup?: string | null;
}

interface ZcodeHookEvent {
  name: string;
  timeout: number;
  matcher?: string;
}

function zcodeHomeDir(): string {
  return path.join(os.homedir(), '.zcode');
}

function zcodeGlobalConfigPaths(): string[] {
  const cliDir = path.join(zcodeHomeDir(), 'cli');
  return [path.join(cliDir, 'config.json'), path.join(cliDir, 'setting.json')];
}

/**
 * ZCode config file: active global CLI config (setting.json once the app has
 * migrated, else config.json), or workspace `.zcode/config.json` (or existing
 * `zcode.json`).
 */
export function zcodeConfigPath(projectDir?: string): string {
  if (!projectDir) {
    const [configPath, settingPath] = zcodeGlobalConfigPaths();
    return fs.existsSync(settingPath!) ? settingPath! : configPath!;
  }
  const dotConfig = path.join(projectDir, '.zcode', 'config.json');
  const legacy = path.join(projectDir, 'zcode.json');
  if (!fs.existsSync(dotConfig) && fs.existsSync(legacy)) return legacy;
  return dotConfig;
}

/** Whether ZCode's global config location exists. */
export function zcodeConfigPresent(): boolean {
  try {
    return fs.existsSync(zcodeHomeDir());
  } catch {
    return false;
  }
}

function hookToken(eventName: string): string {
  return eventName.length > 0 ? `${eventName[0]!.toLowerCase()}${eventName.slice(1)}` : eventName;
}

function zodEntry(event: ZcodeHookEvent, command: string): HookEntry {
  const entry = {
    hooks: [{ type: 'command', command, timeout: event.timeout }],
  };
  return event.matcher === undefined
    ? (entry as HookEntry)
    : ({ ...entry, matcher: event.matcher } as HookEntry);
}

function hooksContainer(config: Record<string, unknown>): Record<string, unknown> {
  const existing = config.hooks;
  return existing && typeof existing === 'object' && !Array.isArray(existing)
    ? (existing as Record<string, unknown>)
    : {};
}

const ZCODE_TRACE_EVENTS: readonly ZcodeHookEvent[] = [
  { name: 'PostToolUse', timeout: 30, matcher: '*' },
  { name: 'PostToolUseFailure', timeout: 30, matcher: '*' },
  { name: 'Stop', timeout: 30 },
  { name: 'SessionStart', timeout: 10 },
];

const ZCODE_MEMORY_RECALL: ZcodeHookEvent = { name: 'UserPromptSubmit', timeout: 10 };

export function installZcodeHooks(
  opts: ZcodeInstallOptions,
  component: HookComponent,
): ZcodeInstallResult {
  const hooksPath = zcodeConfigPath(opts.projectDir);
  const config = readJsonObject(hooksPath);
  const existingEvents = readHookEvents(config, [...EVENTS_PATH]);
  const env =
    component === 'guard' ? guardHookConfigEnv(opts) : traceHookConfigEnv(existingEvents, opts);
  const invoke = (event: string) => buildHookInvokeCommand(env, 'zcode', hookToken(event));

  const additions: Record<string, HookEntry[]> = {};
  if (component === 'guard') {
    const guardEvent: ZcodeHookEvent = { name: 'PreToolUse', timeout: 10, matcher: '*' };
    additions[guardEvent.name] = [zodEntry(guardEvent, invoke(guardEvent.name))];
  } else {
    for (const event of ZCODE_TRACE_EVENTS) {
      additions[event.name] = [zodEntry(event, invoke(event.name))];
    }
    additions[ZCODE_MEMORY_RECALL.name] =
      opts.memoryMode === 'inject'
        ? [zodEntry(ZCODE_MEMORY_RECALL, invoke(ZCODE_MEMORY_RECALL.name))]
        : [];
  }

  const merged = mergeHookEvents(existingEvents, additions, componentReplacePredicate(component));
  for (const [event, entries] of Object.entries(merged)) {
    if (Array.isArray(entries) && entries.length === 0) delete merged[event];
  }
  const hooks = hooksContainer(config);
  hooks.enabled = true;
  hooks.events = merged;
  config.hooks = hooks;
  const configBackup = writeJsonAndTouch(hooksPath, config);

  if (opts.projectDir) {
    const relative = path.relative(opts.projectDir, hooksPath);
    ensureGitignore(opts.projectDir, relative.endsWith('zcode.json') ? 'zcode.json' : '.zcode');
  } else {
    // The inactive sibling (e.g. pre-migration config.json) is no longer read
    // by ZCode; strip any stale Provon-owned hooks so only one file carries them.
    for (const candidate of zcodeGlobalConfigPaths()) {
      if (candidate !== hooksPath) removeZcodeOwnedHooks(candidate, isProvonOwnedCommand);
    }
  }

  return {
    target: 'zcode',
    hooksPath,
    scope: opts.projectDir ? 'project' : 'global',
    configBackup,
    ...(opts.projectDir ? { secretFileTracked: isGitTracked(opts.projectDir, hooksPath) } : {}),
  };
}

function removeZcodeOwnedHooks(
  hooksPath: string,
  shouldRemove: (command: string) => boolean,
): { existed: boolean; removed: number } {
  if (!fs.existsSync(hooksPath)) return { existed: false, removed: 0 };
  const config = readJsonObject(hooksPath);
  const existingEvents = readHookEvents(config, [...EVENTS_PATH]);
  const { events, removed } = removeOwnedHooksFromEvents(existingEvents, shouldRemove);
  if (removed > 0) {
    const hooks = hooksContainer(config);
    if (Object.keys(events).length === 0) delete hooks.events;
    else hooks.events = events;
    config.hooks = hooks;
    writeJsonAndTouch(hooksPath, config);
  }
  return { existed: true, removed };
}

export function uninstallZcodeHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  const activePath = zcodeConfigPath(opts.projectDir);
  const candidatePaths = opts.projectDir ? [activePath] : zcodeGlobalConfigPaths();
  const shouldRemove = componentReplacePredicate(component);
  let existed = false;
  let removed = 0;
  for (const hooksPath of candidatePaths) {
    const result = removeZcodeOwnedHooks(hooksPath, shouldRemove);
    existed = existed || result.existed;
    removed += result.removed;
  }
  return {
    target: 'zcode',
    path: activePath,
    scope: opts.projectDir ? 'project' : 'global',
    existed,
    removed,
  };
}
