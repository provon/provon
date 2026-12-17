// Read-only inspection of installed guard/trace hook components. `provon setup
// status` reports what each supported agent currently has on disk; it never
// installs, rewrites, or calls the network.

import { readFileSync } from 'node:fs';
import { claudeSettingsPath } from './claude.js';
import { codexHooksPath } from './codex.js';
import { cursorHooksPath } from './cursor.js';
import { dshPluginPath } from './dsh.js';
import { ALL_TARGETS, hookAgentId, targetDetected, type TargetName } from './install-targets.js';
import { HOOK_MARKER, type HookComponent } from './merge.js';
import { opencodePluginPath } from './opencode.js';
import { piExtensionPath } from './pi.js';

export interface HookComponentStatus {
  installed: boolean;
  path: string | null;
}

export interface HookTargetStatus {
  agent: string;
  target: TargetName;
  detected: boolean;
  guard: HookComponentStatus;
  trace: HookComponentStatus;
}

/**
 * Claude/Codex/Cursor share one JSON hooks file, so the generated command text
 * identifies the component. OpenCode/Pi/dsh generate one plugin file per
 * component, so the ownership marker plus the file itself is the evidence.
 */
const SHARED_CONFIG_TARGETS: ReadonlySet<TargetName> = new Set(['claude', 'codex', 'cursor']);

const COMPONENT_PROBE: Record<HookComponent, string> = {
  guard: 'guard evaluate',
  trace: 'ingest trace',
};

export function hookInstallationStatuses(projectDir?: string): HookTargetStatus[] {
  return ALL_TARGETS.map((target) => ({
    agent: hookAgentId(target),
    target,
    detected: targetDetected(target),
    guard: componentStatus(target, 'guard', projectDir),
    trace: componentStatus(target, 'trace', projectDir),
  }));
}

/**
 * Guard now requires the trace companion for the incremental conversation
 * window. Existing guard-only installs (created before the bundle) are reported
 * so `doctor` can guide a re-install. dsh's trace component is intentionally
 * not installed by the CLI orchestration (its own harness ships capture), so it
 * is excluded from this CLI-side guidance.
 */
export function guardTraceCompanionWarnings(statuses: readonly HookTargetStatus[]): string[] {
  return statuses
    .filter(
      (status) => status.target !== 'dsh' && status.guard.installed && !status.trace.installed,
    )
    .map(
      (status) =>
        `Agent ${status.agent} has guard hooks but no trace capture. Run \`provon setup guard --agent ${status.agent}\` to install the required trace component.`,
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
      ? content.includes(COMPONENT_PROBE[component])
      : content.includes(HOOK_MARKER),
    path,
  };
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
      // dsh only supports a global install; a project-scoped status has nothing
      // to report for it.
      return projectDir ? null : dshPluginPath(component);
  }
}
