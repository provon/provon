// `provon setup guard` command body. It selects coding agents with the shared
// `--agent <id>` vocabulary and installs the guard decision hooks together
// with the trace capture component that supplies guard evidence. Uninstall
// removes the whole integrated hook set.

import { Command } from 'commander';
import { CliCommandInputError } from '../cli-errors.js';
import type { CliRuntime, GlobalOptions } from '../cli-runtime.js';
import { configureCommandIo, runCommandAction } from '../command-action.js';
import { writeSuccess } from '../output.js';
import { collectString } from '../parsing.js';
import {
  ALL_TARGETS,
  HOOK_AGENT_IDS,
  HOOK_AGENT_TARGETS,
  installHookTarget,
  targetDetected,
  targetUndetectedReason,
  uninstallHookTarget,
  type TargetName,
} from './install-targets.js';
import type { HookComponent, HookConfigOptions, UninstallResult } from './merge.js';
import { dshBundleGuidance, type DshBundleGuidance } from './dsh.js';
import { resolveReportingConfig } from './reporting-config.js';

/** Supported hook agent ids (`claude-code`, `deepseek-harness`, `cursor`, …). */
export { HOOK_AGENT_IDS } from './install-targets.js';

export interface HookSetupOptions {
  agent?: string[];
  all?: boolean;
  projectDir?: string;
  uninstall?: boolean;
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
}

/**
 * The guard integration is one product path: the synchronous PreToolUse guard
 * hooks block or allow tool calls, and the trace capture component uploads the
 * session evidence the diagnostics and Findings read models consume. Install
 * and uninstall therefore always move both components together.
 */
export const GUARD_SETUP_COMPONENTS: HookComponent[] = ['guard', 'trace'];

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

/** Map `--agent` ids to install targets; no explicit ids means every hook target. */
function resolveHookTargets(options: HookSetupOptions): {
  targets: TargetName[];
  explicit: boolean;
} {
  const ids = (options.agent ?? []).map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0) return { targets: [...ALL_TARGETS], explicit: false };
  const targets: TargetName[] = [];
  for (const id of ids) {
    const target = HOOK_AGENT_TARGETS[id];
    if (!target) {
      throw new CliCommandInputError(
        'setup.hooks.unknown_agent',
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
  options: HookSetupOptions,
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
  };
}

export async function runHookSetup(
  runtime: CliRuntime,
  command: Command,
  options: HookSetupOptions,
  components: HookComponent[],
  uninstallComponents: HookComponent[] = components,
): Promise<void> {
  if (options.uninstall === true) {
    runHookUninstall(runtime, options, uninstallComponents);
    return;
  }

  const global = command.optsWithGlobals<GlobalOptions>();
  const { targets, explicit } = resolveHookTargets(options);
  const resolved = await resolveReportingConfig(runtime, global);
  // dsh is converged on its in-process bundle, which carries its own key
  // configuration, so a dsh-only setup must not require CLI credentials.
  const requiresCliCredentials = targets.some((target) => target !== 'dsh');
  if (requiresCliCredentials && !resolved.projectId) {
    throw new CliCommandInputError(
      'MISSING_PROJECT_ID',
      'Missing project. Run `provon auth login` or pass global --project <id>.',
    );
  }
  if (requiresCliCredentials && !resolved.apiKey) {
    throw new CliCommandInputError(
      'setup.hooks.missing_project_api_key',
      'Guard and trace hooks need a project API key. Run `provon auth token set --api-key <key> --project <id>` first; a browser login alone cannot be baked into hooks.',
      { details: { projectId: resolved.projectId } },
    );
  }

  const hookOpts = buildHookConfigOptions(resolved, options);
  const installed: Array<Record<string, unknown>> = [];
  const skipped: Array<{ target: string; component?: string; reason: string }> = [];
  const guidance: DshBundleGuidance[] = [];
  const warnings: string[] = [];
  const trackedSecretTargets = new Set<string>();
  const configBackups: string[] = [];

  for (const target of targets) {
    // dsh is supported solely through the @provon/dsh cordis bundle. Emit
    // onboarding/migration guidance instead of generating CLI spawner plugins.
    if (target === 'dsh') {
      guidance.push(dshBundleGuidance());
      continue;
    }
    // An explicitly named agent is always installed; a bare run only touches
    // targets detected on disk unless --all opts into the rest.
    if (!explicit && options.all !== true && !targetDetected(target)) {
      skipped.push({ target, reason: targetUndetectedReason(target) });
      continue;
    }
    for (const component of components) {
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
          component,
          reason: `install failed: ${(err as Error).message}`,
        });
      }
    }
  }

  const nextActions: Array<{ label: string; command: string }> = [];
  for (const item of guidance) {
    warnings.push(`dsh: ${item.reason}`);
    warnings.push(`dsh: install the bundle with \`${item.installCommand}\`. ${item.keyHint}`);
    warnings.push(`dsh: ${item.restart}`);
    warnings.push(
      'dsh: the bundle defaults to mode "protect" (denies blocked calls). Set mode: "observe" in the plugin config to record decisions without blocking.',
    );
    nextActions.push({ label: 'Install the Provon dsh bundle', command: item.installCommand });
    if (item.legacyInstalled) {
      warnings.push(
        'dsh: retired CLI-generated hooks are still present; remove them to avoid duplicate decisions.',
      );
      nextActions.push({
        label: 'Remove retired CLI dsh hooks',
        command: item.cleanupCommand,
      });
    }
  }

  if (skipped.length) {
    warnings.push(
      `Skipped: ${skipped
        .map(
          (entry) =>
            `${entry.target}${entry.component ? `/${entry.component}` : ''} (${entry.reason})`,
        )
        .join('; ')}`,
    );
  }
  if (options.all === true) warnings.push('--all: tool detection skipped.');

  for (const backup of configBackups) {
    warnings.push(
      `A hook config file was unreadable and its original contents were preserved at ${backup}; review the backup and restore any settings you need.`,
    );
  }

  if (components.includes('guard') && (options.failMode ?? 'open') !== 'closed') {
    warnings.push(
      'Guard failure policy is fail-OPEN: when Provon is unreachable, times out, or returns an unreadable decision, tool calls are allowed but the failure is recorded. Re-run with --fail-mode closed to block instead.',
    );
  }
  if (components.includes('guard')) {
    warnings.push(
      'New projects enable the high-confidence default rules (secret leakage and catastrophic-command block). Existing projects keep their rule configuration; enable or tune rules in the Workbench (Rules).',
    );
  }

  writeSuccess(
    runtime,
    {
      installed,
      skipped,
      guidance,
      projectId: resolved.projectId,
      apiKeyBaked: Boolean(resolved.apiKey),
      components,
      ...(components.includes('guard') ? { failMode: options.failMode ?? 'open' } : {}),
      ...(components.includes('trace')
        ? {
            mode: hookOpts.mode ?? 'all',
            reportLevel: hookOpts.reportLevel ?? 'full',
            append: options.append === true,
          }
        : {}),
    },
    { warnings, nextActions },
  );
}

function runHookUninstall(
  runtime: CliRuntime,
  options: HookSetupOptions,
  components: HookComponent[],
): void {
  const { targets } = resolveHookTargets(options);
  const results: UninstallResult[] = [];
  for (const target of targets) {
    // dsh cleanup is global and removes both retired components in one pass;
    // project-scoped flags do not apply to it.
    if (target === 'dsh') {
      try {
        results.push(uninstallHookTarget(target, components[0] ?? 'guard', undefined));
      } catch {
        /* best-effort */
      }
      continue;
    }
    for (const component of components) {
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

function addAgentOptions(command: Command): Command {
  return command
    .option(
      '--agent <id>',
      `agent to set up (repeatable or comma-separated): ${HOOK_AGENT_IDS.join(', ')}`,
      collectAgent,
    )
    .option('--all', 'include agents that are not detected on disk')
    .option(
      '--project-dir <path>',
      'install to project-level directories (default: global user config)',
    )
    .option('--uninstall', 'remove the selected hooks instead of installing them');
}

function addTraceOptions(command: Command): Command {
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

/** Create the single `setup guard` subcommand (guard decision + trace evidence). */
export function createGuardSetupCommand(runtime: CliRuntime): Command {
  const command = new Command('guard').description(
    'Install PreToolUse guard hooks that block tool calls before they run, plus trace evidence capture.',
  );
  addAgentOptions(command)
    .option(
      '--fail-mode <open|closed>',
      'PreToolUse decision when the guard API cannot answer',
      'open',
    )
    .action((options: HookSetupOptions) =>
      runCommandAction(runtime, () =>
        runHookSetup(runtime, command, options, GUARD_SETUP_COMPONENTS, GUARD_SETUP_COMPONENTS),
      ),
    );
  addTraceOptions(command);
  configureCommandIo(command, runtime);
  return command;
}
