// `provon setup guard|ingest` command bodies. Each subcommand selects coding
// agents with the shared `--agent <id>` vocabulary and installs/removes only
// its own hook components.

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

type HookSetupKind = 'guard' | 'ingest';

/**
 * Install sets. The incremental eval contract keys the server-side conversation
 * window on the OTel trace stream, so installing guard also installs the trace
 * capture component for the same agents. `ingest` installs trace alone.
 */
export const COMPONENTS_BY_KIND: Record<HookSetupKind, HookComponent[]> = {
  guard: ['guard', 'trace'],
  ingest: ['trace'],
};

/**
 * Uninstall stays scoped to the command's own component: removing guard must
 * not tear down trace the user installed (or that guard's companion install
 * added) independently; `provon setup ingest --uninstall` owns trace removal.
 */
const UNINSTALL_COMPONENTS_BY_KIND: Record<HookSetupKind, HookComponent[]> = {
  guard: ['guard'],
  ingest: ['trace'],
};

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
  if (!resolved.projectId) {
    throw new CliCommandInputError(
      'MISSING_PROJECT_ID',
      'Missing project. Run `provon auth login` or pass global --project <id>.',
    );
  }
  if (!resolved.apiKey) {
    throw new CliCommandInputError(
      'setup.hooks.missing_project_api_key',
      'Guard and trace hooks need a project API key. Run `provon auth token set --api-key <key> --project <id>` first; a browser login alone cannot be baked into hooks.',
      { details: { projectId: resolved.projectId } },
    );
  }

  const hookOpts = buildHookConfigOptions(resolved, options);
  const installed: Array<Record<string, unknown>> = [];
  const skipped: Array<{ target: string; component?: string; reason: string }> = [];
  const warnings: string[] = [];

  for (const target of targets) {
    if (target === 'dsh' && options.projectDir) {
      skipped.push({ target, reason: 'dsh has no project-level config; use global install' });
      continue;
    }
    // An explicitly named agent is always installed; a bare run only touches
    // targets detected on disk unless --all opts into the rest.
    if (!explicit && options.all !== true && !targetDetected(target)) {
      skipped.push({ target, reason: targetUndetectedReason(target) });
      continue;
    }
    for (const component of components) {
      if (component === 'trace' && target === 'dsh') {
        skipped.push({
          target,
          component,
          reason: 'dsh trace capture is not available in this build; use guard hooks',
        });
        continue;
      }
      try {
        installed.push(
          installHookTarget({
            target,
            component,
            opts: hookOpts,
            projectDir: options.projectDir,
          }),
        );
      } catch (err) {
        skipped.push({
          target,
          component,
          reason: `install failed: ${(err as Error).message}`,
        });
      }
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

  writeSuccess(
    runtime,
    {
      installed,
      skipped,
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
    { warnings },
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
    if (target === 'dsh' && options.projectDir) continue;
    for (const component of components) {
      if (component === 'trace' && target === 'dsh') continue;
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

/** Create one `setup guard|ingest` subcommand. */
export function createHookSetupCommand(kind: HookSetupKind, runtime: CliRuntime): Command {
  const command = new Command(kind);
  if (kind === 'guard') {
    command.description(
      'Install synchronous PreToolUse guard hooks that block tool calls before they run.',
    );
    addAgentOptions(command).option(
      '--fail-mode <open|closed>',
      'PreToolUse decision when the guard API cannot answer',
      'open',
    );
  } else {
    command.description('Install trace hooks that upload agent sessions as OTel evidence.');
    addTraceOptions(addAgentOptions(command));
  }
  command.action((options: HookSetupOptions) =>
    runCommandAction(runtime, () =>
      runHookSetup(
        runtime,
        command,
        options,
        COMPONENTS_BY_KIND[kind],
        UNINSTALL_COMPONENTS_BY_KIND[kind],
      ),
    ),
  );
  configureCommandIo(command, runtime);
  return command;
}
