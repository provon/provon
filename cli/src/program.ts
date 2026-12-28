import { Command } from 'commander';
import type { CliRuntime } from './cli-runtime.js';
import { configureCommandIo } from './command-action.js';
import { registerApiKeyCommands } from './commands/api-key.js';
import { registerAuthCommands } from './commands/auth.js';
import { registerConfigCommands } from './commands/config.js';
import { registerConnectorCommands } from './commands/connector.js';
import { registerCheckCommands } from './commands/check.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { registerFindingCommands } from './commands/finding.js';
import { registerHookCommands } from './commands/hook.js';
import { registerMemoryCommands } from './commands/memory.js';
import { registerPluginCommands } from './commands/plugin.js';
import { registerProjectCommands } from './commands/project.js';
import { registerRunnerCommands } from './commands/runner.js';
import { registerTraceCommands } from './commands/trace.js';
import { registerWorkspaceCommands } from './commands/workspace.js';

export interface CliProgramOptions {
  version: string;
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  runtime: Omit<CliRuntime, 'stdout' | 'stderr'>;
}

export function createCliProgram(options: CliProgramOptions): Command {
  const program = new Command();
  program
    .name('provon')
    .description('Agent-oriented command-line workflows for the Provon platform.')
    .version(options.version, '-v, --version', 'print the CLI version')
    .option('--api-key <key>', 'Provon project API key (env: PROVON_API_KEY)')
    .option('--project <id>', 'project id for workspace-scoped API routes (env: PROVON_PROJECT_ID)')
    .option('--profile <name>', 'local auth profile name (env: PROVON_PROFILE)')
    .allowExcessArguments(false)
    .exitOverride();

  program.configureOutput({
    writeOut: options.stdout,
    writeErr: options.stderr,
  });

  const runtime = {
    stdout: options.stdout,
    stderr: options.stderr,
    ...options.runtime,
  };

  registerAuthCommands(program, runtime);
  registerApiKeyCommands(program, runtime);
  registerConfigCommands(program, runtime);
  registerConnectorCommands(program, runtime);
  registerCheckCommands(program, runtime);
  registerDoctorCommand(program, runtime);
  registerFindingCommands(program, runtime);
  // The `gateway` and `mcp` command groups are intentionally absent while the
  // AI Gateway and MCP product surfaces are hidden. Their implementations were
  // removed from the CLI build; restore the command modules and registration
  // from git when those surfaces are exposed.
  registerHookCommands(program, runtime);
  registerMemoryCommands(program, runtime);
  registerPluginCommands(program, runtime);
  registerProjectCommands(program, runtime);
  registerRunnerCommands(program, runtime);
  registerTraceCommands(program, runtime);
  registerWorkspaceCommands(program, runtime);

  // Commands declared without their own `configureCommandIo` would otherwise
  // write help and usage errors straight to process streams; apply the runtime
  // IO (and suppressed plain-text errors) across the whole tree.
  configureCommandTree(program, runtime);

  return program;
}

function configureCommandTree(command: Command, runtime: CliRuntime): void {
  configureCommandIo(command, runtime);
  for (const child of command.commands) {
    configureCommandTree(child, runtime);
  }
}
