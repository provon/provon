// Coding-agent target selection and per-target install/uninstall dispatch shared
// by the guard and trace hook commands. Each command owns a HookComponent; the
// per-target installers keep guard and trace entries independent.

import {
  AGENT_CATALOG,
  agentCatalogEntryByTarget,
  type AgentCatalogTarget,
} from '@provon/agent-catalog';
import type { HookComponent, HookConfigOptions, UninstallResult } from './merge.js';
import { installAntigravityHooks, uninstallAntigravityHooks } from './antigravity.js';
import { installClaudeHooks, uninstallClaudeHooks } from './claude.js';
import {
  installCodebuddyHooks,
  installQoderHooks,
  installQwenHooks,
  installTraeHooks,
  installWorkbuddyHooks,
  uninstallCodebuddyHooks,
  uninstallQoderHooks,
  uninstallQwenHooks,
  uninstallTraeHooks,
  uninstallWorkbuddyHooks,
} from './claude-format-hosts.js';
import { installCodexHooks, uninstallCodexHooks } from './codex.js';
import { installCopilotHooks, uninstallCopilotHooks } from './copilot.js';
import { installCursorHooks, uninstallCursorHooks } from './cursor.js';
import { installDroidHooks, uninstallDroidHooks } from './droid.js';
import { installHermesHooks, uninstallHermesHooks } from './hermes.js';
import { installKimiHooks, uninstallKimiHooks } from './kimi.js';
import { installMinimaxHooks, uninstallMinimaxHooks } from './minimax.js';
import { installOmpHooks, uninstallOmpHooks } from './omp.js';
import { installOpencodeHooks, uninstallOpencodeHooks } from './opencode.js';
import { installPiHooks, uninstallPiHooks } from './pi.js';
import { installZcodeHooks, uninstallZcodeHooks } from './zcode.js';

export type TargetName = AgentCatalogTarget;

export const ALL_TARGETS: TargetName[] = AGENT_CATALOG.map((entry) => entry.target);

/**
 * Hosts that install the CLI Agent Hook (one unified decision + evidence
 * integration), in catalog display order. dsh is intentionally absent: it is
 * served by the in-process `@provon/dsh` plugin managed by
 * `provon plugin install dsh`.
 */
export const HOOK_TARGETS: TargetName[] = AGENT_CATALOG.filter(
  (entry) => entry.integration === 'hook',
).map((entry) => entry.target);

/**
 * Hook agent ids deliberately follow the Gateway setup vocabulary
 * (`claude-code`, …). `deepseek-harness` is a plugin target, not a hook target,
 * and is rejected with a pointer to `provon plugin install dsh`.
 */
export const HOOK_AGENT_TARGETS: Record<string, TargetName> = Object.fromEntries(
  AGENT_CATALOG.filter((entry) => entry.integration === 'hook').map((entry) => [
    entry.id,
    entry.target,
  ]),
);

export const HOOK_AGENT_IDS = Object.keys(HOOK_AGENT_TARGETS);

/** Agent id accepted by the plugin surface for DeepSeek Harness. */
export const DSH_AGENT_ID = AGENT_CATALOG.find((entry) => entry.integration === 'plugin')!.id;

export function hookAgentId(target: TargetName): string {
  return agentCatalogEntryByTarget(target)?.id ?? target;
}

/** Hosts that read hook configuration from the project directory; others are global-only or plugin-managed. */
export function hasProjectHookConfig(target: TargetName): boolean {
  return agentCatalogEntryByTarget(target)?.capabilities.hookConfig === 'project';
}

export function installHookTarget(input: {
  target: TargetName;
  component: HookComponent;
  opts: HookConfigOptions;
  projectDir?: string;
  configDir?: string;
}): Record<string, unknown> {
  const common = { ...input.opts, projectDir: input.projectDir, configDir: input.configDir };
  switch (input.target) {
    case 'claude':
      return installClaudeHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'codex':
      return installCodexHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'opencode':
      return installOpencodeHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'cursor':
      return installCursorHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'pi':
      return installPiHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'codebuddy':
      return installCodebuddyHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'droid':
      return installDroidHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'qwen':
      return installQwenHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'qoder':
      return installQoderHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'antigravity':
      return installAntigravityHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'copilot':
      return installCopilotHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'omp':
      return installOmpHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'hermes':
      return installHermesHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'kimi':
      return installKimiHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'zcode':
      return installZcodeHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'minimax':
      return installMinimaxHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'trae':
      return installTraeHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'workbuddy':
      return installWorkbuddyHooks(common, input.component) as unknown as Record<string, unknown>;
    case 'dsh':
      // dsh is converged on the @provon/dsh bundle; runHookSetup handles it
      // with bundle guidance and never reaches the per-target installer.
      throw new Error('dsh uses the @provon/dsh bundle instead of generated CLI hooks');
  }
}

export function uninstallHookTarget(
  target: TargetName,
  component: HookComponent,
  projectDir?: string,
  configDir?: string,
): UninstallResult {
  switch (target) {
    case 'claude':
      return uninstallClaudeHooks({ projectDir }, component);
    case 'codex':
      return uninstallCodexHooks({ projectDir }, component);
    case 'opencode':
      return uninstallOpencodeHooks({ projectDir }, component);
    case 'dsh':
      // dsh has no generated Agent Hook; it is managed by `provon plugin`.
      throw new Error('dsh is managed by `provon plugin uninstall dsh`, not Agent Hooks.');
    case 'cursor':
      return uninstallCursorHooks({ projectDir }, component);
    case 'pi':
      return uninstallPiHooks({ projectDir }, component);
    case 'codebuddy':
      return uninstallCodebuddyHooks({ projectDir }, component);
    case 'droid':
      return uninstallDroidHooks({ projectDir }, component);
    case 'qwen':
      return uninstallQwenHooks({ projectDir }, component);
    case 'qoder':
      return uninstallQoderHooks({ projectDir, configDir }, component);
    case 'antigravity':
      return uninstallAntigravityHooks({ projectDir }, component);
    case 'copilot':
      return uninstallCopilotHooks({ projectDir }, component);
    case 'omp':
      return uninstallOmpHooks({ projectDir }, component);
    case 'hermes':
      return uninstallHermesHooks({ projectDir }, component);
    case 'kimi':
      return uninstallKimiHooks({ projectDir }, component);
    case 'zcode':
      return uninstallZcodeHooks({ projectDir }, component);
    case 'minimax':
      return uninstallMinimaxHooks({ projectDir }, component);
    case 'trae':
      return uninstallTraeHooks({ projectDir, configDir }, component);
    case 'workbuddy':
      return uninstallWorkbuddyHooks({ projectDir, configDir }, component);
  }
}
