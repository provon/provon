// Installers for coding agents that read Claude Code's JSON hook format
// (`<settings.json>.hooks.<Event> → [{ matcher?, hooks: [{ type, command }] }]`).
//
// CodeBuddy Code is a Claude Code fork with the same hook schema; Qwen Code
// and Qoder CLI adopted it as their settings hook format. Each host keeps its
// own settings file and event set, so guard and trace components install and
// uninstall independently through the shared merge helpers.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentCatalogTarget } from '@provon/agent-catalog';
import {
  buildHookInvokeCommand,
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

interface ClaudeFormatLocation {
  /** Project-level install dir; omit for the host's global settings directory. */
  projectDir?: string;
  /** Exact global directory selected by agent discovery. */
  configDir?: string;
}

export interface ClaudeFormatInstallOptions extends HookConfigOptions, ClaudeFormatLocation {}

export interface ClaudeFormatInstallResult {
  target: string;
  settingsPath: string;
  scope: 'global' | 'project';
  /** Project settings file is already git-tracked; .gitignore cannot hide the key. */
  secretFileTracked?: boolean;
  /** A pre-existing unparseable settings file was preserved at this backup path. */
  configBackup?: string | null;
}

interface ClaudeFormatEvent {
  name: string;
  timeout: number;
  /** Matcher group for tool-scoped events; omitted for lifecycle events. */
  matcher?: string;
}

interface ClaudeFormatHost {
  target: AgentCatalogTarget;
  settingsPath(projectDir?: string, configDir?: string): string;
  traceEvents: readonly ClaudeFormatEvent[];
  memoryRecall?: ClaudeFormatEvent;
}

function homeDir(): string {
  return os.homedir();
}

function absoluteEnvDir(name: string): string | undefined {
  const configured = process.env[name]?.trim();
  return configured && path.isAbsolute(configured) ? configured : undefined;
}

function configDirPresent(dir: () => string): boolean {
  try {
    return fs.existsSync(dir());
  } catch {
    return false;
  }
}

function hookEntry(event: ClaudeFormatEvent, command: string): HookEntry {
  const entry = {
    hooks: [
      {
        type: 'command',
        command,
        timeout: event.timeout,
      },
    ],
  };
  return event.matcher === undefined
    ? (entry as HookEntry)
    : ({ ...entry, matcher: event.matcher } as HookEntry);
}

/** Hook invoke token for a host event name (`PostToolUse` → `postToolUse`). */
function hookToken(eventName: string): string {
  return eventName.length > 0 ? `${eventName[0]!.toLowerCase()}${eventName.slice(1)}` : eventName;
}

function installClaudeFormatHooks(
  opts: ClaudeFormatInstallOptions,
  component: HookComponent,
  host: ClaudeFormatHost,
): ClaudeFormatInstallResult {
  const settingsPath = host.settingsPath(opts.projectDir, opts.configDir);
  const settings = readJsonObject(settingsPath);
  const existingHooks = readHookEvents(settings);
  const env =
    component === 'guard'
      ? guardHookConfigEnv(opts)
      : traceHookConfigEnv(existingHooks, opts, host.target);
  const invoke = (event: string) => buildHookInvokeCommand(env, host.target, event);

  const additions: Record<string, HookEntry[]> = {};
  if (component === 'guard') {
    const guardEvent: ClaudeFormatEvent = { name: 'PreToolUse', timeout: 10, matcher: '*' };
    additions[guardEvent.name] = [hookEntry(guardEvent, invoke(hookToken(guardEvent.name)))];
  } else {
    for (const event of host.traceEvents) {
      additions[event.name] = [hookEntry(event, invoke(hookToken(event.name)))];
    }
    // Per-turn memory recall is a memory feature: register UserPromptSubmit only
    // in inject mode. An empty entry list on the off path still goes through the
    // merge so a previously installed recall command is pruned on mode switch.
    if (host.memoryRecall) {
      const recall = host.memoryRecall;
      additions[recall.name] =
        opts.memoryMode === 'inject' ? [hookEntry(recall, invoke(hookToken(recall.name)))] : [];
    }
  }

  const mergedHooks = mergeHookEvents(
    existingHooks,
    additions,
    isComponentCommand(component, host.target),
  );
  // A mode switch to memory off prunes our recall command; drop the now-empty
  // event key so the settings file keeps no stale `UserPromptSubmit: []`.
  if (host.memoryRecall) {
    const recallEntries = mergedHooks[host.memoryRecall.name];
    if (recallEntries && recallEntries.length === 0) delete mergedHooks[host.memoryRecall.name];
  }
  settings.hooks = mergedHooks;
  const configBackup = writeJsonAndTouch(settingsPath, settings);

  if (opts.projectDir) ensureGitignore(opts.projectDir, path.basename(path.dirname(settingsPath)));

  return {
    target: host.target,
    settingsPath,
    scope: opts.projectDir ? 'project' : 'global',
    configBackup,
    ...(opts.projectDir ? { secretFileTracked: isGitTracked(opts.projectDir, settingsPath) } : {}),
  };
}

function uninstallClaudeFormatHooks(
  opts: ClaudeFormatLocation,
  component: HookComponent,
  host: ClaudeFormatHost,
): UninstallResult {
  const settingsPath = host.settingsPath(opts.projectDir, opts.configDir);
  const { existed, removed } = uninstallHooksFromFile(
    settingsPath,
    isComponentCommand(component, host.target),
  );
  return {
    target: host.target,
    path: settingsPath,
    scope: opts.projectDir ? 'project' : 'global',
    existed,
    removed,
  };
}

// ---------- CodeBuddy Code ----------

function codebuddyGlobalDir(): string {
  return absoluteEnvDir('CODEBUDDY_CONFIG_DIR') ?? path.join(homeDir(), '.codebuddy');
}

function codebuddyConfigDir(projectDir?: string): string {
  return projectDir ? path.join(projectDir, '.codebuddy') : codebuddyGlobalDir();
}

export function codebuddySettingsPath(projectDir?: string): string {
  return path.join(codebuddyConfigDir(projectDir), 'settings.json');
}

export function codebuddyConfigPresent(): boolean {
  return configDirPresent(codebuddyConfigDir);
}

const CODEBUDDY_HOST: ClaudeFormatHost = {
  target: 'codebuddy',
  settingsPath: codebuddySettingsPath,
  traceEvents: [
    { name: 'PostToolUse', timeout: 30, matcher: '*' },
    { name: 'Stop', timeout: 30, matcher: '*' },
    { name: 'SubagentStop', timeout: 30, matcher: '*' },
    { name: 'PreCompact', timeout: 15, matcher: '*' },
    { name: 'SessionStart', timeout: 10, matcher: '*' },
    { name: 'SessionEnd', timeout: 30, matcher: '*' },
  ],
  memoryRecall: { name: 'UserPromptSubmit', timeout: 10, matcher: '*' },
};

export function installCodebuddyHooks(
  opts: ClaudeFormatInstallOptions,
  component: HookComponent,
): ClaudeFormatInstallResult {
  return installClaudeFormatHooks(opts, component, CODEBUDDY_HOST);
}

export function uninstallCodebuddyHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  return uninstallClaudeFormatHooks(opts, component, CODEBUDDY_HOST);
}

// ---------- Qwen Code ----------

function qwenHomeDir(): string {
  return absoluteEnvDir('QWEN_HOME') ?? path.join(homeDir(), '.qwen');
}

function qwenConfigDir(projectDir?: string): string {
  return projectDir ? path.join(projectDir, '.qwen') : qwenHomeDir();
}

export function qwenSettingsPath(projectDir?: string): string {
  return path.join(qwenConfigDir(projectDir), 'settings.json');
}

export function qwenConfigPresent(): boolean {
  return configDirPresent(qwenConfigDir);
}

const QWEN_HOST: ClaudeFormatHost = {
  target: 'qwen',
  settingsPath: qwenSettingsPath,
  traceEvents: [
    { name: 'PostToolUse', timeout: 30, matcher: '*' },
    { name: 'PostToolUseFailure', timeout: 30, matcher: '*' },
    { name: 'Stop', timeout: 30 },
    { name: 'SubagentStop', timeout: 30 },
    { name: 'PreCompact', timeout: 15 },
    { name: 'PostCompact', timeout: 30 },
    { name: 'SessionStart', timeout: 10 },
    { name: 'SessionEnd', timeout: 30 },
  ],
  memoryRecall: { name: 'UserPromptSubmit', timeout: 10 },
};

export function installQwenHooks(
  opts: ClaudeFormatInstallOptions,
  component: HookComponent,
): ClaudeFormatInstallResult {
  return installClaudeFormatHooks(opts, component, QWEN_HOST);
}

export function uninstallQwenHooks(
  opts: { projectDir?: string },
  component: HookComponent,
): UninstallResult {
  return uninstallClaudeFormatHooks(opts, component, QWEN_HOST);
}

// ---------- Qoder CLI (international and CN builds) ----------

export function qoderSettingsPath(projectDir?: string, configDir?: string): string {
  const directory = projectDir
    ? path.join(projectDir, '.qoder')
    : (configDir ?? path.join(homeDir(), '.qoder'));
  return path.join(directory, 'settings.json');
}

const QODER_HOST: ClaudeFormatHost = {
  target: 'qoder',
  settingsPath: qoderSettingsPath,
  traceEvents: [
    { name: 'PostToolUse', timeout: 30, matcher: '*' },
    { name: 'PostToolUseFailure', timeout: 30, matcher: '*' },
    { name: 'Stop', timeout: 30 },
    { name: 'SubagentStop', timeout: 30 },
    { name: 'PreCompact', timeout: 15 },
    { name: 'PostCompact', timeout: 30 },
    { name: 'SessionStart', timeout: 10 },
    { name: 'SessionEnd', timeout: 30 },
  ],
  memoryRecall: { name: 'UserPromptSubmit', timeout: 10 },
};

export function installQoderHooks(
  opts: ClaudeFormatInstallOptions,
  component: HookComponent,
): ClaudeFormatInstallResult {
  return installClaudeFormatHooks(opts, component, QODER_HOST);
}

export function uninstallQoderHooks(
  opts: ClaudeFormatLocation,
  component: HookComponent,
): UninstallResult {
  return uninstallClaudeFormatHooks(opts, component, QODER_HOST);
}

// ---------- TRAE IDE (`trae` / `trae-cn`) ----------

export function traeSettingsPath(projectDir?: string, configDir?: string): string {
  const directory = projectDir
    ? path.join(projectDir, '.trae')
    : (configDir ?? path.join(homeDir(), '.trae'));
  return path.join(directory, 'hooks.json');
}

const TRAE_HOST: ClaudeFormatHost = {
  target: 'trae',
  settingsPath: traeSettingsPath,
  traceEvents: [
    { name: 'PostToolUse', timeout: 30, matcher: '*' },
    { name: 'Stop', timeout: 30 },
    { name: 'SessionStart', timeout: 10 },
  ],
  memoryRecall: { name: 'UserPromptSubmit', timeout: 10 },
};

export function installTraeHooks(
  opts: ClaudeFormatInstallOptions,
  component: HookComponent,
): ClaudeFormatInstallResult {
  return installClaudeFormatHooks(opts, component, TRAE_HOST);
}

export function uninstallTraeHooks(
  opts: ClaudeFormatLocation,
  component: HookComponent,
): UninstallResult {
  return uninstallClaudeFormatHooks(opts, component, TRAE_HOST);
}

// ---------- WorkBuddy ----------

export function workbuddySettingsPath(projectDir?: string, configDir?: string): string {
  const directory = projectDir
    ? path.join(projectDir, '.workbuddy')
    : (configDir ?? path.join(homeDir(), '.workbuddy'));
  return path.join(directory, 'settings.json');
}

const WORKBUDDY_HOST: ClaudeFormatHost = {
  target: 'workbuddy',
  settingsPath: workbuddySettingsPath,
  traceEvents: [
    { name: 'PostToolUse', timeout: 30, matcher: '*' },
    { name: 'PostToolUseFailure', timeout: 30, matcher: '*' },
    { name: 'Stop', timeout: 30 },
    { name: 'SubagentStop', timeout: 30 },
    { name: 'PreCompact', timeout: 15 },
    { name: 'PostCompact', timeout: 30 },
    { name: 'SessionStart', timeout: 10 },
    { name: 'SessionEnd', timeout: 30 },
  ],
  memoryRecall: { name: 'UserPromptSubmit', timeout: 10 },
};

export function installWorkbuddyHooks(
  opts: ClaudeFormatInstallOptions,
  component: HookComponent,
): ClaudeFormatInstallResult {
  return installClaudeFormatHooks(opts, component, WORKBUDDY_HOST);
}

export function uninstallWorkbuddyHooks(
  opts: ClaudeFormatLocation,
  component: HookComponent,
): UninstallResult {
  return uninstallClaudeFormatHooks(opts, component, WORKBUDDY_HOST);
}
