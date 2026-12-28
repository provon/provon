// Read-only inspection of installed Agent Hook components. `provon hook status`
// reports what each supported agent currently has on disk; it never installs,
// rewrites, or calls the network. The active {@link probeInstalledHookCommands}
// executes the stored commands with an empty stdin under a minimal PATH so
// `doctor` can detect the "installed but the launcher cannot start" failure
// (e.g. a bare `provon` that is absent from a GUI launch PATH).

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { agentCatalogEntryByTarget } from '@provon/agent-catalog';
import { createAgentDiscovery } from './agent-discovery.js';
import { hookComponentPath } from './agent-paths.js';
import { ANTIGRAVITY_HOOK_SET } from './antigravity.js';
import { hermesHookEvents, hermesScriptConfigElements } from './hermes.js';
import {
  HOOK_TARGETS,
  hasProjectHookConfig,
  hookAgentId,
  type TargetName,
} from './install-targets.js';
import { kimiHookEvents } from './kimi.js';
import {
  entryHooks,
  hookCommandConfigElements,
  hookCommandText,
  isComponentCommand,
  isProvonCommandForTarget,
  provonCommandPhase,
  readHookEvents,
  readJsonObject,
  CONFIG_ENV,
  HOOK_MARKER,
  type HookComponent,
  type HookEntry,
  type TraceConfigElement,
} from './merge.js';
import { OMP_HOOK_MARKERS } from './omp.js';
import { PI_HOOK_MARKERS } from './pi.js';

export interface HookComponentStatus {
  installed: boolean;
  path: string | null;
}

export interface HookBinding {
  projectId: string;
  apiUrl: string | null;
}

type AgentDiscovery = ReturnType<typeof createAgentDiscovery>;
type AgentResolution = ReturnType<AgentDiscovery['resolve']>;

interface HookConfigurationStatus {
  guard: HookComponentStatus;
  trace: HookComponentStatus;
  /** Project actually baked into the installed hook config, never the CLI profile. */
  binding: HookBinding | null;
}

export interface HookEditionStatus extends HookConfigurationStatus {
  edition: string;
  label: string;
  presence: AgentResolution['presence'];
  connectable: boolean;
}

export interface HookTargetStatus extends HookConfigurationStatus {
  agent: string;
  target: TargetName;
  presence: AgentResolution['presence'];
  connectable: boolean;
  editions: HookEditionStatus[];
  selectedEdition: string | null;
}

/**
 * Hosts that store Provon hooks inside a JSON config file (shared or
 * Provon-owned). OpenCode/Pi/OMP generate one plugin file per component, so the
 * ownership marker plus the file itself is their evidence.
 */
function hasSharedHookConfig(target: TargetName): boolean {
  return agentCatalogEntryByTarget(target)?.capabilities.hookStorage === 'config-file';
}

export function hookInstallationStatuses(
  projectDir?: string,
  discovery: AgentDiscovery = createAgentDiscovery(),
): HookTargetStatus[] {
  return HOOK_TARGETS.map((target) =>
    hookTargetStatus(target, discovery.resolve(target), projectDir),
  ).sort((left, right) => statusOrder(left) - statusOrder(right));
}

function emptyHookConfiguration(): HookConfigurationStatus {
  return {
    guard: { installed: false, path: null },
    trace: { installed: false, path: null },
    binding: null,
  };
}

export function hookTargetStatus(
  target: TargetName,
  resolution: AgentResolution,
  projectDir?: string,
): HookTargetStatus {
  const editions = projectDir
    ? []
    : resolution.editions.map(({ edition, label, presence, connectable, configDir }) => ({
        edition,
        label,
        presence,
        connectable,
        ...hookConfigurationStatus(target, undefined, configDir),
      }));
  const selected = editions.find((edition) => edition.edition === resolution.selectedEdition);
  const installed = editions.filter(hasInstalledHooks);
  const projection = selected ?? (installed.length === 1 ? installed[0] : undefined);
  const configuration =
    editions.length > 0
      ? (projection ?? emptyHookConfiguration())
      : hookConfigurationStatus(target, projectDir);
  const { guard, trace, binding } = configuration;
  return {
    agent: hookAgentId(target),
    target,
    presence: resolution.presence,
    connectable: projectDir
      ? hasProjectHookConfig(target) &&
        (resolution.connectable || resolution.editions.some((edition) => edition.connectable))
      : resolution.connectable,
    guard,
    trace,
    binding,
    editions,
    selectedEdition: selected?.edition ?? null,
  };
}

function hookConfigurationStatus(
  target: TargetName,
  projectDir?: string,
  configDir?: string,
): HookConfigurationStatus {
  if (projectDir && !hasProjectHookConfig(target)) return emptyHookConfiguration();
  const guardPath = hookComponentPath(target, 'guard', projectDir, configDir);
  const tracePath = hookComponentPath(target, 'trace', projectDir, configDir);
  if (hasSharedHookConfig(target)) {
    const commands = guardPath ? sharedConfigCommands(target, guardPath) : [];
    const guard = { installed: commands.some(isComponentCommand('guard')), path: guardPath };
    const trace = { installed: commands.some(isComponentCommand('trace')), path: tracePath };
    return { guard, trace, binding: sharedConfigBinding(target, commands) };
  }
  const guard = componentStatus(target, 'guard', guardPath);
  const trace = componentStatus(target, 'trace', tracePath);
  const binding = pluginBinding([guardPath, tracePath]);
  return { guard, trace, binding };
}

export function hasInstalledHooks(status: HookConfigurationStatus): boolean {
  return status.guard.installed || status.trace.installed;
}

/** Connected agents first, then installed/detected hosts, then the rest; catalog order breaks ties. */
function statusOrder(status: HookTargetStatus): number {
  const configurations = [status, ...status.editions];
  if (configurations.some((entry) => hasInstalledHooks(entry) && entry.binding?.projectId))
    return 0;
  if (configurations.some(hasInstalledHooks) || status.presence === 'installed') return 1;
  return status.presence === 'config-only' ? 2 : 3;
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

/** Event map at `target`'s layout inside its JSON hook config file. */
function readTargetHookEvents(target: TargetName, file: string): Record<string, HookEntry[]> {
  if (target === 'antigravity') {
    const data = readJsonObject(file);
    const hookSet = data[ANTIGRAVITY_HOOK_SET];
    return hookSet && typeof hookSet === 'object' && !Array.isArray(hookSet)
      ? readHookEvents(hookSet as Record<string, unknown>, [])
      : {};
  }
  if (target === 'hermes') return hermesHookEvents(file);
  if (target === 'kimi') return kimiHookEvents(file);
  const data = readJsonObject(file);
  if (target === 'droid') return readHookEvents(data, []);
  if (target === 'zcode') return readHookEvents(data, ['hooks', 'events']);
  return readHookEvents(data);
}

function sharedConfigCommands(target: TargetName, file: string): string[] {
  const commands: string[] = [];
  const events = readTargetHookEvents(target, file);
  for (const entries of Object.values(events)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      for (const hook of entryHooks(entry)) {
        const command = hookCommandText(hook);
        if (command && isProvonCommandForTarget(command, target)) commands.push(command);
      }
    }
  }
  return commands;
}

function sharedConfigBinding(target: TargetName, commands: readonly string[]): HookBinding | null {
  if (commands.length === 0) return null;
  if (target === 'hermes') {
    for (const component of ['guard', 'trace'] as const) {
      const binding = bindingFromElements(hermesScriptConfigElements(component));
      if (binding) return binding;
    }
    return null;
  }
  for (const command of commands) {
    const binding = bindingFromElements(hookCommandConfigElements(command));
    if (binding) return binding;
  }
  return null;
}

function pluginBinding(files: readonly (string | null)[]): HookBinding | null {
  for (const file of files) {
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
  return statuses.flatMap((status) => {
    if (agentCatalogEntryByTarget(status.target)?.capabilities.hookConfig === 'plugin') return [];
    const configurations = status.editions.length
      ? status.editions
      : [{ ...status, edition: null }];
    return configurations
      .filter((entry) => entry.guard.installed && !entry.trace.installed)
      .map(({ edition }) => {
        const selector = `${status.agent}${edition ? ` --edition ${edition}` : ''}`;
        const label = `${status.agent}${edition ? ` (${edition})` : ''}`;
        return `Agent ${label} has decision hooks but no evidence capture. Run \`provon hook install --agent ${selector}\` to install the complete Agent Hook.`;
      });
  });
}

function componentStatus(
  target: TargetName,
  component: HookComponent,
  path: string | null,
): HookComponentStatus {
  if (!path) return { installed: false, path: null };
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    return { installed: false, path };
  }
  return {
    installed: generatedPluginContains(target, component, content),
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
  if (target === 'omp') {
    return content.includes(OMP_HOOK_MARKERS[component]) || content.includes(CONFIG_ENV);
  }
  return content.includes(HOOK_MARKER) || content.includes(CONFIG_ENV);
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
  for (const {
    target,
    guard: { path: file },
  } of hookInstallationStatuses(projectDir)) {
    if (!hasSharedHookConfig(target) || !file) continue;
    for (const command of sharedConfigCommands(target, file)) {
      if (seen.has(command)) continue;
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
