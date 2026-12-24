// `provon hook` — the single Agent Hook product surface.
//
//   provon hook install|uninstall|status   user-facing management
//   provon hook invoke <source> <event>    hidden runtime entry baked into
//                                          host hook configs; routes the
//                                          synchronous decision events to the
//                                          guard and evidence events to the
//                                          detached trace shipper.

import { Command } from 'commander';
import { AGENT_CATALOG } from '@provon/agent-catalog';
import type { CliRuntime, GlobalOptions } from '../cli-runtime.js';
import { configureCommandIo, runCommandAction } from '../command-action.js';
import { writeSuccess } from '../output.js';
import { dispatchGuard } from '../agent-hooks/runtime/guard.js';
import {
  applyTraceFlagValues,
  dispatch,
  type TraceFlagValues,
} from '../agent-hooks/runtime/dispatch.js';
import { isDecisionHookEvent } from '../agent-hooks/hook-event-phase.js';
import {
  addAgentOptions,
  addTraceOptions,
  installHooks,
  uninstallHooks,
  type HookInstallOptions,
} from '../agent-hooks/hook-install.js';
import { hookInstallationStatuses } from '../agent-hooks/installation-status.js';
import { resolveReportingConfig } from '../agent-hooks/reporting-config.js';

export function registerHookCommands(program: Command, runtime: CliRuntime): void {
  const hook = new Command('hook').description(
    'Install and manage the Provon Agent Hook for coding agents (tool decisions + session evidence).',
  );

  const install = new Command('install').description(
    'Install the Provon Agent Hook for connectable coding agents.',
  );
  addAgentOptions(install);
  addTraceOptions(install);
  install
    .option('--fail-mode <open|closed>', 'decision when the Provon API cannot answer', 'open')
    .option(
      '--memory-mode <off|inject>',
      'how project memories are injected: SessionStart baseline plus per-prompt recall (Claude/Cursor), or off',
      'inject',
    )
    .action((options: HookInstallOptions) =>
      runCommandAction(runtime, () => installHooks(runtime, install, options)),
    );
  configureCommandIo(install, runtime);

  const uninstall = new Command('uninstall').description(
    'Remove the Provon Agent Hook entries from selected coding agents.',
  );
  addAgentOptions(uninstall);
  uninstall.action((options: HookInstallOptions) =>
    runCommandAction(runtime, async () => {
      uninstallHooks(runtime, options);
    }),
  );
  configureCommandIo(uninstall, runtime);

  const status = new Command('status')
    .description('Show coding agent discovery, connectability, and installed Agent Hooks.')
    .option('--project-dir <path>', 'inspect project-level installs instead of global ones');
  status.action((options: { projectDir?: string }) =>
    runCommandAction(runtime, async () => {
      const global = status.optsWithGlobals<GlobalOptions>();
      const credential = await resolveReportingConfig(runtime, global);
      writeSuccess(runtime, {
        scope: options.projectDir ? 'project' : 'global',
        credential: {
          projectId: credential.projectId || null,
          apiUrl: credential.apiUrl ?? null,
          projectApiKeyConfigured: Boolean(credential.apiKey),
        },
        agents: hookInstallationStatuses(options.projectDir),
      });
    }),
  );
  configureCommandIo(status, runtime);

  // Hidden runtime contract: installed hook commands invoke this. It never
  // appears in help and is not a user product surface.
  const invoke = hook
    .command('invoke', { hidden: true })
    .description('Internal runtime entry for installed Agent Hooks. Not for manual use.')
    .argument('[source]', `hook source (${AGENT_CATALOG.map((entry) => entry.source).join(', ')})`)
    .argument('[hook]', 'host hook event name')
    .option('--mode <coding|coding_write|in_repo|all>', 'report mode override')
    .option('--report-level <full|summary>', 'report level override')
    .option('--disable <0|1>', 'disable tracing')
    .option('--path <dir>', 'session directory filter');
  configureCommandIo(invoke, runtime);
  invoke.action(async (source?: string, hookEvent?: string, options?: TraceFlagValues) => {
    applyTraceFlagValues({
      mode: options?.mode,
      reportLevel: options?.reportLevel,
      path: options?.path,
      disable: options?.disable,
    });
    const argv: [string, string] = [source ?? '', hookEvent ?? ''];
    if (isDecisionHookEvent(hookEvent)) {
      await dispatchGuard(argv);
    } else {
      await dispatch(argv);
    }
  });

  hook.addCommand(install);
  hook.addCommand(uninstall);
  hook.addCommand(status);
  configureCommandIo(hook, runtime);
  program.addCommand(hook);
}
