// `provon setup` is the single entry point for connecting an agent to Provon.
// The integrated guard path installs synchronous PreToolUse guard hooks plus
// the trace evidence capture they depend on. A bare `provon setup` runs that
// same path with defaults; `provon setup status` reports installation state.

import { Command } from 'commander';
import type { CliRuntime, GlobalOptions } from '../cli-runtime.js';
import { configureCommandIo, runCommandAction } from '../command-action.js';
import { writeSuccess } from '../output.js';
import {
  GUARD_SETUP_COMPONENTS,
  createGuardSetupCommand,
  runHookSetup,
  type HookSetupOptions,
} from '../agent-hooks/setup-commands.js';
import { hookInstallationStatuses } from '../agent-hooks/installation-status.js';
import { resolveReportingConfig } from '../agent-hooks/reporting-config.js';

function defaultHookOptions(): HookSetupOptions {
  return { agent: [], all: false };
}

export function registerSetupCommands(program: Command, runtime: CliRuntime): void {
  const setup = new Command('setup')
    .description('Set up Provon for a coding agent: guard hooks with trace evidence.')
    // Bare `setup` runs the guard path; any stray token (e.g. the retired
    // `setup ingest` selection) is a usage error rather than a silent alias.
    .allowExcessArguments(false);

  const guard = createGuardSetupCommand(runtime);
  const status = new Command('status')
    .description('Show the local guard/trace hook installation status for each agent.')
    .option('--project-dir <path>', 'inspect project-level installs instead of global ones');

  setup.addCommand(guard);
  setup.addCommand(status);

  setup.action(async () => {
    await runCommandAction(runtime, async () => {
      await runHookSetup(runtime, guard, defaultHookOptions(), GUARD_SETUP_COMPONENTS);
    });
  });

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

  configureCommandIo(setup, runtime);
  program.addCommand(setup);
}
