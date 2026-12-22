// Read-only inspection of installed Agent Hook components. `provon hook status`
// reports what each supported agent currently has on disk; it never installs,
// rewrites, or calls the network. The active {@link probeInstalledHookCommands}
// executes the stored commands with an empty stdin under a minimal PATH so
// `doctor` can detect the "installed but the launcher cannot start" failure
// (e.g. a bare `provon` that is absent from a GUI launch PATH).

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { claudeSettingsPath } from './claude.js';
import { codexHooksPath } from './codex.js';
import { cursorHooksPath } from './cursor.js';
import { HOOK_TARGETS, hookAgentId, targetDetected, type TargetName } from './install-targets.js';
import {
  entryHooks,
  hookCommandConfigElements,
  isProvonOwnedCommand,
  provonCommandPhase,
  readHookEvents,
  readJsonObject,
  CONFIG_ENV,
  HOOK_MARKER,
  type HookComponent,
  type TraceConfigElement,
} from './merge.js';
import { opencodePluginPath } from './opencode.js';
import { PI_HOOK_MARKERS, piExtensionPath } from './pi.js';

export interface HookComponentStatus {
  installed: boolean;
  path: string | null;
}

export interface HookBinding {
  projectId: string;
  apiUrl: string | null;
}

export interface HookTargetStatus {
  agent: string;
  target: TargetName;
  detected: boolean;
  guard: HookComponentStatus;
  trace: HookComponentStatus;
  /** Project actually baked into the installed hook config, never the CLI profile. */
  binding: HookBinding | null;
}

/**
 * Claude/Codex/Cursor share one JSON hooks file, so the generated command text
 * identifies the event set. OpenCode/Pi generate one plugin file per
 * component, so the ownership marker plus the file itself is the evidence.
 */
const SHARED_CONFIG_TARGETS: ReadonlySet<TargetName> = new Set(['claude', 'codex', 'cursor']);

/** Evidence event tokens each shared-config host bakes into `hook invoke`. */
const EVIDENCE_EVENTS: Partial<Record<TargetName, string[]>> = {
  claude: [
    'postToolUse',
    'stop',
    'subagentStop',
    'preCompact',
    'sessionStart',
    'userPromptSubmit',
    'sessionEnd',
  ],
  codex: [
    'postToolUse',
    'stop',
    'subagentStop',
    'preCompact',
    'postCompact',
    'sessionStart',
    'sessionEnd',
  ],
  cursor: [
    'postToolUse',
    'postToolUseFailure',
    'stop',
    'subagentStop',
    'preCompact',
    'sessionStart',
    'beforeSubmitPrompt',
    'sessionEnd',
  ],
};

export function hookInstallationStatuses(projectDir?: string): HookTargetStatus[] {
  return HOOK_TARGETS.map((target) => {
    const guard = componentStatus(target, 'guard', projectDir);
    const trace = componentStatus(target, 'trace', projectDir);
    return {
      agent: hookAgentId(target),
      target,
      detected: targetDetected(target),
      guard,
      trace,
      binding: SHARED_CONFIG_TARGETS.has(target)
        ? sharedConfigBinding(target, projectDir)
        : pluginBinding(target, projectDir),
    };
  });
}

function bindingFromElements(elements: readonly TraceConfigElement[]): HookBinding | null {
  for (const element of elements) {
    const projectId = element['project_id'] ?? element['projectId'];
    if (typeof projectId === 'string' && projectId) {
      const apiUrl = element['api_url'] ?? element['apiUrl'];
      return { projectId, apiUrl: typeof apiUrl === 'string' && apiUrl ? apiUrl : null };
    }
  }
  return null;
}

function sharedConfigBinding(target: TargetName, projectDir?: string): HookBinding | null {
  const file = componentPath(target, 'guard', projectDir);
  if (!file) return null;
  const events = readHookEvents(readJsonObject(file));
  for (const entries of Object.values(events)) {
    for (const entry of entries) {
      for (const hook of entryHooks(entry)) {
        const command = hook.command;
        if (!command || !isProvonOwnedCommand(command)) continue;
        const binding = bindingFromElements(hookCommandConfigElements(command));
        if (binding) return binding;
      }
    }
  }
  return null;
}

function pluginBinding(target: TargetName, projectDir?: string): HookBinding | null {
  for (const component of ['guard', 'trace'] as const) {
    const file = componentPath(target, component, projectDir);
    if (!file) continue;
    let source: string;
    try {
      source = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const binding = bindingFromElements(pluginConfigElements(source));
    if (binding) return binding;
  }
  return null;
}

function pluginConfigElements(source: string): TraceConfigElement[] {
  const marker = 'const PROVON_ENV = ';
  const markerIndex = source.indexOf(marker);
  if (markerIndex < 0) return [];
  const start = source.indexOf('{', markerIndex + marker.length);
  if (start < 0) return [];
  const env = readJsonObjectAt(source, start);
  const rawConfig = env?.[CONFIG_ENV];
  if (typeof rawConfig !== 'string') return [];
  try {
    const parsed = JSON.parse(rawConfig);
    return (Array.isArray(parsed) ? parsed : [parsed]).filter(
      (el): el is TraceConfigElement => el != null && typeof el === 'object' && !Array.isArray(el),
    );
  } catch {
    return [];
  }
}

function readJsonObjectAt(source: string, start: number): Record<string, unknown> | null {
  if (source[start] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(source.slice(start, index + 1)) as unknown;
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * A complete Agent Hook install carries both the decision events and the
 * evidence events. A guard-only install (older builds) is reported so
 * `doctor` can guide a re-install.
 */
export function guardTraceCompanionWarnings(statuses: readonly HookTargetStatus[]): string[] {
  return statuses
    .filter(
      (status) => status.target !== 'dsh' && status.guard.installed && !status.trace.installed,
    )
    .map(
      (status) =>
        `Agent ${status.agent} has decision hooks but no evidence capture. Run \`provon hook install --agent ${status.agent}\` to install the complete Agent Hook.`,
    );
}

function sharedConfigContains(
  target: TargetName,
  component: HookComponent,
  content: string,
): boolean {
  if (component === 'guard') {
    return /\bhook\s+invoke\s+\S+\s+preToolUse\b/.test(content);
  }
  const events = EVIDENCE_EVENTS[target] ?? [];
  return events.some((event) =>
    new RegExp(`\\bhook\\s+invoke\\s+${target}\\s+${event}\\b`).test(content),
  );
}

function componentStatus(
  target: TargetName,
  component: HookComponent,
  projectDir?: string,
): HookComponentStatus {
  const path = componentPath(target, component, projectDir);
  if (!path) return { installed: false, path: null };
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    return { installed: false, path };
  }
  return {
    installed: SHARED_CONFIG_TARGETS.has(target)
      ? sharedConfigContains(target, component, content)
      : generatedPluginContains(target, component, content),
    path,
  };
}

function generatedPluginContains(
  target: TargetName,
  component: HookComponent,
  content: string,
): boolean {
  if (target === 'pi') {
    return content.includes(PI_HOOK_MARKERS[component]) || content.includes(CONFIG_ENV);
  }
  return content.includes(HOOK_MARKER) || content.includes(CONFIG_ENV);
}

function componentPath(
  target: TargetName,
  component: HookComponent,
  projectDir?: string,
): string | null {
  switch (target) {
    case 'claude':
      return claudeSettingsPath(projectDir);
    case 'codex':
      return codexHooksPath(projectDir);
    case 'cursor':
      return cursorHooksPath(projectDir);
    case 'opencode':
      return opencodePluginPath(projectDir, component);
    case 'pi':
      return piExtensionPath(projectDir, component);
    case 'dsh':
      // dsh is managed by `provon plugin`, not the hook status surface.
      return null;
  }
}

export interface HookCommandHealth {
  target: TargetName;
  component: HookComponent;
  /** The exact stored shell command that was probed. */
  command: string;
  ok: boolean;
  status: number | null;
  error?: string;
  /** Baked guard failure policy is fail-closed. */
  failClosed: boolean;
}

const PROBE_TIMEOUT_MS = 6_000;

/**
 * Run each installed Provon shell command with an empty stdin under a minimal
 * PATH. Empty stdin makes both entries return before any network/cursor work,
 * so this only verifies the launcher starts (the exact failure a GUI launch with
 * a bare `provon` would hit). JSON-config hosts only; OpenCode/Pi are plugin
 * files whose launcher is baked absolute at generation time.
 */
export function probeInstalledHookCommands(projectDir?: string): HookCommandHealth[] {
  if (process.platform === 'win32') return [];
  const results: HookCommandHealth[] = [];
  const seen = new Set<string>();
  for (const target of SHARED_CONFIG_TARGETS) {
    const file = componentPath(target, 'guard', projectDir);
    if (!file) continue;
    const events = readHookEvents(readJsonObject(file));
    for (const entries of Object.values(events)) {
      for (const entry of entries) {
        for (const hook of entryHooks(entry)) {
          const command = hook.command;
          if (!command || !isProvonOwnedCommand(command) || seen.has(command)) continue;
          seen.add(command);
          const phase = provonCommandPhase(command);
          results.push({
            target,
            component: phase === 'decision' ? 'guard' : 'trace',
            command,
            ...probeHookCommand(command),
            failClosed: /guard_fail_mode["']?\s*:\s*["']closed["']/.test(command),
          });
        }
      }
    }
  }
  return results;
}

function probeHookCommand(command: string): {
  ok: boolean;
  status: number | null;
  error?: string;
} {
  try {
    const result = spawnSync('sh', ['-c', command], {
      input: '',
      encoding: 'utf8',
      timeout: PROBE_TIMEOUT_MS,
      // Reproduce a GUI/IDE launch: no interactive-shell PATH additions. The
      // command itself re-prepends its baked node dir and uses an absolute
      // launcher for new installs. PROVON_GUARD_PROBE makes an empty stdin a
      // launcher-only check (no decision/evidence/network).
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME ?? '', PROVON_GUARD_PROBE: '1' },
    });
    if (result.error) {
      return { ok: false, status: null, error: result.error.message };
    }
    if (result.status !== 0) {
      const detail = (result.stderr ?? '').trim().split('\n').slice(-2).join(' ').slice(-200);
      return { ok: false, status: result.status, ...(detail ? { error: detail } : {}) };
    }
    return { ok: true, status: 0 };
  } catch (error) {
    return {
      ok: false,
      status: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
