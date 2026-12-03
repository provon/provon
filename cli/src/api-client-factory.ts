import { Command } from 'commander';
import { CliApiClient, resolveApiClientOptions } from './api-client.js';
import type { CliRuntime, GlobalOptions } from './cli-runtime.js';

export async function createApiClient(
  runtime: CliRuntime,
  command: Command,
): Promise<CliApiClient> {
  const global = command.optsWithGlobals<GlobalOptions>();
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
