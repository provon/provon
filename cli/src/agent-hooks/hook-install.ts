// `provon hook install|uninstall` orchestration. It selects coding agents with
// the shared `--agent <id>` vocabulary and installs the ONE Agent Hook
// integration: synchronous tool-call decisions plus the session evidence
// capture that supplies diagnostics. Both event sets always move together;
// uninstall removes the whole integrated hook set.
//
// DeepSeek Harness is not a hook target: it uses the in-process @provon/dsh
// plugin managed by `provon plugin install dsh`.

import { Command } from 'commander';
import { CliCommandInputError } from '../cli-errors.js';
import type { CliRuntime, GlobalOptions } from '../cli-runtime.js';
import { writeSuccess } from '../output.js';
import { collectString } from '../parsing.js';
import { createAgentDiscovery } from './agent-discovery.js';
import { hasInstalledHooks, hookTargetStatus } from './installation-status.js';
import {
  DSH_AGENT_ID,
  HOOK_AGENT_IDS,
  HOOK_AGENT_TARGETS,
  HOOK_TARGETS,
  hasProjectHookConfig,
  installHookTarget,
  uninstallHookTarget,
  type TargetName,
} from './install-targets.js';
import type { HookConfigOptions, UninstallResult } from './merge.js';
import { resolveReportingConfig } from './reporting-config.js';
import { normalizeMemoryMode } from './memory-mode.js';

/** Supported hook agent ids (`claude-code`, `codex`, `cursor`, …). */
export { HOOK_AGENT_IDS } from './install-targets.js';

export interface HookInstallOptions {
  agent?: string[];
  edition?: string;
  projectDir?: string;
  failMode?: 'open' | 'closed';
  mode?: string;
  reportLevel?: string;
  disable?: string;
  append?: boolean;
  repo?: string[];
  path?: string[];
  skill?: string[];
  skillKeyword?: string[];
  mcp?: string[];
  keyword?: string[];
  cli?: string[];
  memoryMode?: string;
}

function collectAgent(value: string, previous: string[] = []): string[] {
  const ids = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return [...previous, ...ids];
}

function stringArray(values?: string[]): string[] | undefined {
  const items = (values ?? []).map((value) => value.trim()).filter(Boolean);
  return items.length ? items : undefined;
}

/** Map `--agent` ids to hook targets before matching installations. */
function resolveHookTargets(options: HookInstallOptions): {
  targets: TargetName[];
  explicit: boolean;
} {
  const ids = (options.agent ?? []).map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0 && options.edition === undefined) {
    return { targets: [...HOOK_TARGETS], explicit: false };
  }
  const targets: TargetName[] = [];
  for (const id of ids) {
    if (id === DSH_AGENT_ID || id === 'dsh') {
      throw new CliCommandInputError(
        'hook.install.dsh_uses_plugin',
        'DeepSeek Harness uses the in-process Provon plugin, not an Agent Hook. Run `provon plugin install dsh`.',
        { details: { pluginCommand: 'provon plugin install dsh' } },
      );
    }
    const target = Object.hasOwn(HOOK_AGENT_TARGETS, id) ? HOOK_AGENT_TARGETS[id] : undefined;
    if (!target) {
      throw new CliCommandInputError(
        'hook.install.unknown_agent',
        `Unknown hook agent '${id}'. Supported agents: ${HOOK_AGENT_IDS.join(', ')}.`,
        { details: { supportedAgents: HOOK_AGENT_IDS } },
      );
    }
    if (!targets.includes(target)) targets.push(target);
  }
  if (options.edition !== undefined && (targets.length !== 1 || options.projectDir)) {
    throw new CliCommandInputError(
      'hook.edition.requires_global_agent',
      '--edition requires exactly one --agent and cannot be combined with --project-dir.',
    );
  }
  return { targets, explicit: true };
}

type AgentResolution = ReturnType<ReturnType<typeof createAgentDiscovery>['resolve']>;
type Edition = AgentResolution['editions'][number];

function requireEdition(resolution: AgentResolution, edition: string): Edition {
  const match = resolution.editions.find((candidate) => candidate.edition === edition);
  if (match) return match;
  throw new CliCommandInputError(
    'hook.edition.unknown',
    `Unknown edition '${edition}'. See \`provon hook status\` for available editions.`,
    { details: { editions: resolution.editions.map((candidate) => candidate.edition) } },
  );
}

interface HookMutationLocation {
  configDir?: string;
}

interface SkippedHookTarget {
  target: TargetName;
  reason: string;
}

function installLocation(
  target: TargetName,
  resolution: AgentResolution,
  options: HookInstallOptions,
  explicit: boolean,
): HookMutationLocation | string {
  if (options.projectDir) {
    if (!hasProjectHookConfig(target)) return 'This agent supports global hooks only.';
    if (
      resolution.connectable ||
      resolution.editions.some((edition) => edition.connectable) ||
      (explicit && resolution.presence !== 'installed')
    ) {
      return {};
    }
  } else {
    if (options.edition !== undefined) {
      const edition = requireEdition(resolution, options.edition);
      return edition.connectable
        ? { configDir: edition.configDir }
        : 'This edition is not available for hook installation.';
    }
    const selected = resolution.editions.find(
      (edition) => edition.edition === resolution.selectedEdition,
    );
    if (selected?.connectable) return { configDir: selected.configDir };
    if (resolution.editions.filter((edition) => edition.connectable).length > 1) {
      return 'Multiple connectable editions found. Select one with --agent and --edition.';
    }
    if (resolution.editions.length === 0 && resolution.connectable) return {};
  }

  switch (resolution.presence) {
    case 'installed':
      return 'No supported Hook installation was verified for this agent.';
    case 'config-only':
      return 'Only configuration was found; the agent installation was not verified.';
    case 'not-found':
      return 'No agent installation was found.';
  }
}

function buildHookConfigOptions(
  resolved: Awaited<ReturnType<typeof resolveReportingConfig>>,
  options: HookInstallOptions,
): HookConfigOptions {
  return {
    projectId: resolved.projectId,
    apiKey: resolved.apiKey,
    apiUrl: resolved.apiUrl,
    otelUrl: resolved.otelUrl,
    mode: options.mode,
    reportLevel: options.reportLevel,
    disable: options.disable === '1',
    append: options.append === true,
    guardFailMode: options.failMode,
    repo: stringArray(options.repo),
    path: stringArray(options.path),
    skill: stringArray(options.skill),
    skillKeyword: stringArray(options.skillKeyword),
    mcp: stringArray(options.mcp),
    keyword: stringArray(options.keyword),
    cli: stringArray(options.cli),
    memoryMode: normalizeMemoryMode(options.memoryMode),
  };
}

export async function installHooks(
  runtime: CliRuntime,
  command: Command,
  options: HookInstallOptions,
): Promise<void> {
  const global = command.optsWithGlobals<GlobalOptions>();
  const { targets, explicit } = resolveHookTargets(options);
  const resolved = await resolveReportingConfig(runtime, global);
  if (!resolved.projectId) {
    throw new CliCommandInputError(
      'MISSING_PROJECT_ID',
      'Missing project. Run `provon auth login` or pass global --project <id>.',
    );
  }
  if (!resolved.apiKey) {
    throw new CliCommandInputError(
      'hook.install.missing_project_api_key',
      'The Agent Hook needs a project API key. Run `provon auth token set --api-key <key> --project <id>` first; a browser login alone cannot be baked into hooks.',
      { details: { projectId: resolved.projectId } },
    );
  }

  const hookOpts = buildHookConfigOptions(resolved, options);
  const installed: Array<Record<string, unknown>> = [];
  const skipped: SkippedHookTarget[] = [];
  const warnings: string[] = [];
  const trackedSecretTargets = new Set<string>();
  const configBackups: string[] = [];

  const discovery = createAgentDiscovery();
  const planned = targets.flatMap((target) => {
    const location = installLocation(target, discovery.resolve(target), options, explicit);
    if (typeof location !== 'string') return [{ target, ...location }];
    skipped.push({ target, reason: location });
    return [];
  });
  for (const { target, configDir } of planned) {
    // The one Agent Hook integration writes both event sets; install the
    // decision set and the evidence set through the same target installer.
    for (const component of ['guard', 'trace'] as const) {
      try {
        const result = installHookTarget({
          target,
          component,
          opts: hookOpts,
          projectDir: options.projectDir,
          configDir,
        }) as Record<string, unknown>;
        installed.push(result);
        if (typeof result.configBackup === 'string' && result.configBackup) {
          configBackups.push(result.configBackup);
        }
        if (result.secretFileTracked === true && !trackedSecretTargets.has(target)) {
          trackedSecretTargets.add(target);
          warnings.push(
            `${target}: the project hook config already contains the baked API key and is tracked by git; .gitignore cannot protect tracked files. Rotate the key and remove the file from version control (or use an environment variable).`,
          );
        }
      } catch (err) {
        skipped.push({
          target,
          reason: `install failed: ${(err as Error).message}`,
        });
      }
    }
  }

  if (skipped.length) {
    warnings.push(
      `Skipped: ${skipped.map((entry) => `${entry.target} (${entry.reason})`).join('; ')}`,
    );
  }

  for (const backup of configBackups) {
    warnings.push(
      `A hook config file was unreadable and its original contents were preserved at ${backup}; review the backup and restore any settings you need.`,
    );
  }

  if ((options.failMode ?? 'open') !== 'closed') {
    warnings.push(
      'Failure policy is fail-OPEN: when Provon is unreachable, times out, or returns an unreadable decision, tool calls are allowed but the failure is recorded. Re-run `provon hook install --fail-mode closed` to block instead.',
    );
  }
  warnings.push(
    'Configure what the hook enforces in the Provon Workbench → Rules; new projects enable the high-confidence default rules (secret leakage and catastrophic-command block).',
  );

  writeSuccess(
    runtime,
    {
      installed,
      skipped,
      projectId: resolved.projectId,
      apiKeyBaked: Boolean(resolved.apiKey),
      integration: 'agent-hook',
      failMode: options.failMode ?? 'open',
      mode: hookOpts.mode ?? 'all',
      reportLevel: hookOpts.reportLevel ?? 'full',
      append: options.append === true,
    },
    { warnings },
  );
}

export function uninstallHooks(runtime: CliRuntime, options: HookInstallOptions): void {
  const { targets } = resolveHookTargets(options);
  const results: UninstallResult[] = [];
  const skipped: SkippedHookTarget[] = [];
  const discovery = createAgentDiscovery();
  for (const target of targets) {
    if (options.projectDir && !hasProjectHookConfig(target)) {
      skipped.push({ target, reason: 'This agent supports global hooks only.' });
      continue;
    }
    let configDir: string | undefined;
    if (!options.projectDir) {
      const resolution = discovery.resolve(target);
      if (options.edition !== undefined) {
        configDir = requireEdition(resolution, options.edition).configDir;
      } else if (resolution.editions.length > 0) {
        const installed = hookTargetStatus(target, resolution).editions.filter(hasInstalledHooks);
        if (installed.length > 1) {
          skipped.push({
            target,
            reason: 'Multiple editions have Provon hooks. Select one with --agent and --edition.',
          });
          continue;
        }
        if (installed.length === 0) continue;
        configDir = resolution.editions.find(
          (edition) => edition.edition === installed[0]!.edition,
        )!.configDir;
      }
    }
    for (const component of ['guard', 'trace'] as const) {
      try {
        results.push(uninstallHookTarget(target, component, options.projectDir, configDir));
      } catch (error) {
        skipped.push({ target, reason: `uninstall failed: ${(error as Error).message}` });
      }
    }
  }
  writeSuccess(
    runtime,
    { results, skipped, totalRemoved: results.reduce((sum, result) => sum + result.removed, 0) },
    {
      warnings: skipped.length
        ? [`Skipped: ${skipped.map(({ target, reason }) => `${target} (${reason})`).join('; ')}`]
        : [],
    },
  );
}

/** Shared agent selection options for `hook install` / `hook uninstall`. */
export function addAgentOptions(command: Command): Command {
  return command
    .option(
      '--agent <id>',
      `agent to manage (repeatable or comma-separated): ${HOOK_AGENT_IDS.join(', ')}`,
      collectAgent,
    )
    .option('--edition <id>', 'select an exact edition of one global agent')
    .option('--project-dir <path>', 'use project-level config (default: global user config)');
}

/** Trace filtering/reporting options carried by the evidence event set. */
export function addTraceOptions(command: Command): Command {
  return command
    .option('--mode <coding|coding_write|in_repo|all>', 'report mode', 'all')
    .option('--report-level <full|summary>', 'report level', 'full')
    .option('--disable <0|1>', 'install hooks switched off', '0')
    .option('--append', 'append an additional reporting target instead of replacing')
    .option(
      '--repo <slug>',
      'only report sessions in this git repo (repeatable)',
      collectString,
      [],
    )
    .option(
      '--path <dir>',
      'only report sessions under this directory (repeatable)',
      collectString,
      [],
    )
    .option(
      '--skill <name>',
      'only report sessions triggering this skill (repeatable)',
      collectString,
      [],
    )
    .option('--skill-keyword <kw>', 'fuzzy skill name keyword (repeatable)', collectString, [])
    .option('--mcp <name>', 'only report sessions calling this MCP (repeatable)', collectString, [])
    .option(
      '--keyword <kw>',
      'only report sessions containing this keyword (repeatable)',
      collectString,
      [],
    )
    .option(
      '--cli <name>',
      'only report sessions running this CLI command (repeatable)',
      collectString,
      [],
    );
}
