// `provon plugin` — management surface for harness plugins. Today the only
// supported plugin is DeepSeek Harness (`dsh`): the in-process @provon/dsh
// bundle that provides tool decisions and complete turn traces.

import { Argument, Command } from 'commander';
import { CliCommandInputError } from '../cli-errors.js';
import type { CliRuntime, GlobalOptions } from '../cli-runtime.js';
import { configureCommandIo, runCommandAction } from '../command-action.js';
import { writeSuccess } from '../output.js';
import {
  dshPluginStatus,
  installDshPlugin,
  uninstallDshPlugin,
} from '../agent-hooks/dsh-plugin.js';
import { resolveReportingConfig } from '../agent-hooks/reporting-config.js';

const SUPPORTED_PLUGINS = ['dsh'] as const;
type PluginName = (typeof SUPPORTED_PLUGINS)[number];

function parsePluginName(value: string): PluginName {
  if ((SUPPORTED_PLUGINS as readonly string[]).includes(value)) return value as PluginName;
  throw new CliCommandInputError(
    'plugin.unsupported',
    `Unsupported plugin '${value}'. Supported plugins: ${SUPPORTED_PLUGINS.join(', ')}.`,
    { details: { supported: SUPPORTED_PLUGINS } },
  );
}

export function registerPluginCommands(program: Command, runtime: CliRuntime): void {
  const plugin = new Command('plugin').description(
    'Install and manage Provon plugins for agent harnesses.',
  );

  const install = new Command('install').description('Install a Provon harness plugin.');
  install.addArgument(new Argument('<name>', 'plugin name').choices([...SUPPORTED_PLUGINS]));
  install
    .option('--profile <name>', 'dsh profile to install into (defaults to the sole profile)')
    .option('--api-key <key>', 'project API key to write into the dsh profile config')
    .option('--api-origin <url>', 'Provon API origin for the plugin')
    .option('--mode <protect|observe>', 'plugin enforcement mode', 'protect')
    .option('--fail-mode <open|closed>', 'decision when the API cannot answer')
    .option(
      '--memory-mode <off|mcp|inject|both>',
      'memory read integration (mcp uses search_memories; inject needs a host context seam)',
      'mcp',
    )
    .action(
      (
        name: string,
        options: {
          profile?: string;
          apiKey?: string;
          apiOrigin?: string;
          mode?: 'protect' | 'observe';
          failMode?: 'open' | 'closed';
          memoryMode?: 'off' | 'mcp' | 'inject' | 'both';
        },
      ) =>
        runCommandAction(runtime, async () => {
          const pluginName = parsePluginName(name);
          if (pluginName !== 'dsh') return;
          const global = install.optsWithGlobals<GlobalOptions>();
          const resolved = await resolveReportingConfig(runtime, global);
          const result = installDshPlugin({
            profile: options.profile,
            apiKey: options.apiKey ?? resolved.apiKey,
            apiOrigin: options.apiOrigin ?? resolved.apiUrl,
            mode: options.mode,
            guardFailMode: options.failMode,
            memoryMode: options.memoryMode,
          });
          writeSuccess(runtime, result, { warnings: result.warnings });
        }),
    );
  configureCommandIo(install, runtime);

  const uninstall = new Command('uninstall').description('Remove a Provon harness plugin.');
  uninstall.addArgument(new Argument('<name>', 'plugin name').choices([...SUPPORTED_PLUGINS]));
  uninstall.option('--profile <name>', 'dsh profile to remove from');
  uninstall.action((name: string, options: { profile?: string }) =>
    runCommandAction(runtime, async () => {
      const pluginName = parsePluginName(name);
      if (pluginName !== 'dsh') return;
      const result = uninstallDshPlugin({ profile: options.profile });
      writeSuccess(runtime, result);
    }),
  );
  configureCommandIo(uninstall, runtime);

  const status = new Command('status').description('Show Provon plugin installation state.');
  status.addArgument(new Argument('[name]', 'plugin name').choices([...SUPPORTED_PLUGINS]));
  status.option('--profile <name>', 'dsh profile to inspect');
  status.action((name: string | undefined, options: { profile?: string }) =>
    runCommandAction(runtime, async () => {
      if (name && parsePluginName(name) !== 'dsh') return;
      writeSuccess(runtime, { dsh: dshPluginStatus({ profile: options.profile }) });
    }),
  );
  configureCommandIo(status, runtime);

  plugin.addCommand(install);
  plugin.addCommand(uninstall);
  plugin.addCommand(status);
  configureCommandIo(plugin, runtime);
  program.addCommand(plugin);
}
