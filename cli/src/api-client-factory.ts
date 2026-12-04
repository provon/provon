import { Command } from 'commander';
import { CliApiClient, resolveApiClientOptions } from './api-client.js';
import type { CliRuntime, GlobalOptions } from './cli-runtime.js';

/**
 * Credentials are process-level options on the root command. Reading them from
 * the root (instead of `optsWithGlobals`) keeps a subcommand option that happens
 * to share a name from overriding the Provon credential for its own request.
 */
function rootCommand(command: Command): Command {
  let root = command;
  while (root.parent) root = root.parent;
  return root;
}

export async function createApiClient(
  runtime: CliRuntime,
  command: Command,
): Promise<CliApiClient> {
  const global = rootCommand(command).opts<GlobalOptions>();
  return new CliApiClient(
    await resolveApiClientOptions({
      apiKey: global.apiKey,
      projectId: global.project,
      profile: global.profile,
      env: runtime.env,
      fetchImpl: runtime.fetchImpl,
      authStore: runtime.authStore,
    }),
  );
}
