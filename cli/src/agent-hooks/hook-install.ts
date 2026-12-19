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
import {
  DSH_AGENT_ID,
  HOOK_AGENT_IDS,
  HOOK_AGENT_TARGETS,
  HOOK_TARGETS,
  installHookTarget,
  targetDetected,
  targetUndetectedReason,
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
  all?: boolean;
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

/** Map `--agent` ids to hook targets; no explicit ids means every detected hook target. */
function resolveHookTargets(options: HookInstallOptions): {
  targets: TargetName[];
  explicit: boolean;
} {
  const ids = (options.agent ?? []).map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0) return { targets: [...HOOK_TARGETS], explicit: false };
  const targets: TargetName[] = [];
  for (const id of ids) {
    if (id === DSH_AGENT_ID || id === 'dsh') {
      throw new CliCommandInputError(
        'hook.install.dsh_uses_plugin',
        'DeepSeek Harness uses the in-process Provon plugin, not an Agent Hook. Run `provon plugin install dsh`.',
        { details: { pluginCommand: 'provon plugin install dsh' } },
      );
    }
    const target = HOOK_AGENT_TARGETS[id];
    if (!target) {
      throw new CliCommandInputError(
        'hook.install.unknown_agent',
        `Unknown hook agent '${id}'. Supported agents: ${HOOK_AGENT_IDS.join(', ')}.`,
        { details: { supportedAgents: HOOK_AGENT_IDS } },
      );
    }
    if (!targets.includes(target)) targets.push(target);
  }
  return { targets, explicit: true };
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
  const skipped: Array<{ target: string; reason: string }> = [];
  const warnings: string[] = [];
  const trackedSecretTargets = new Set<string>();
  const configBackups: string[] = [];

  for (const target of targets) {
    // An explicitly named agent is always installed; a bare run only touches
    // targets detected on disk unless --all opts into the rest.
    if (!explicit && options.all !== true && !targetDetected(target)) {
      skipped.push({ target, reason: targetUndetectedReason(target) });
      continue;
    }
    // The one Agent Hook integration writes both event sets; install the
    // decision set and the evidence set through the same target installer.
    for (const component of ['guard', 'trace'] as const) {
      try {
        const result = installHookTarget({
          target,
          component,
          opts: hookOpts,
          projectDir: options.projectDir,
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
  if (options.all === true) warnings.push('--all: tool detection skipped.');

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
  for (const target of targets) {
    for (const component of ['guard', 'trace'] as const) {
      try {
        results.push(uninstallHookTarget(target, component, options.projectDir));
      } catch {
        /* best-effort */
      }
    }
  }
  writeSuccess(runtime, {
    results,
    totalRemoved: results.reduce((sum, result) => sum + result.removed, 0),
  });
}

/** Shared agent selection options for `hook install` / `hook uninstall`. */
export function addAgentOptions(command: Command): Command {
  return command
    .option(
      '--agent <id>',
      `agent to install for (repeatable or comma-separated): ${HOOK_AGENT_IDS.join(', ')}`,
      collectAgent,
    )
    .option('--all', 'include agents that are not detected on disk')
    .option(
      '--project-dir <path>',
      'install to project-level directories (default: global user config)',
    );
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
