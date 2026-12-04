import { Command } from 'commander';
import { createApiClient } from '../api-client-factory.js';
import { configureCommandIo, runCommandAction } from '../command-action.js';
import type { CliRuntime } from '../cli-runtime.js';
import { CliCommandInputError } from '../cli-errors.js';
import { writeSuccess } from '../output.js';
import { detectShellRc } from './config-files.js';
import {
  anthropicBaseUrlFor,
  DEFAULT_GATEWAY_MODEL,
  resolveGatewayBaseUrl,
  SETUP_KEY_PLACEHOLDER,
} from './gateway-endpoints.js';
import {
  applySetupPlan,
  buildSetupPlan,
  recoverStoredKey,
  resolveHome,
  selectAgents,
} from './setup.js';
import type { SetupContext } from './types.js';

export interface GatewaySetupOptions {
  agent?: string[];
  all: boolean;
  dryRun: boolean;
  gatewayUrl?: string;
  backup: boolean;
  keyName?: string;
  shellRc?: string;
}

function collectAgent(value: string, previous: string[] = []): string[] {
  const ids = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return [...previous, ...ids];
}

/** The `setup gateway` subcommand: configure coding agents for the AI Gateway. */
export function createGatewaySetupCommand(runtime: CliRuntime): Command {
  const setup = new Command('gateway')
    .description('Configure installed coding agents to send model calls through the AI Gateway.')
    .option(
      '--agent <id>',
      'agent to configure (repeatable or comma-separated); omit to auto-detect installed agents',
      collectAgent,
    )
    .option('--all', 'include agents that are not detected on disk')
    .option('--dry-run', 'print the planned file changes without writing them')
    .option('--gateway-url <url>', 'override the Gateway base URL (env: PROVON_GATEWAY_URL)')
    .option('--no-backup', 'do not copy existing config files to <path>.bak before rewriting')
    .option('--key-name <name>', 'name for a newly provisioned project API key')
    .option('--shell-rc <path>', 'override the shell rc file that receives environment exports');

  setup.action((options: GatewaySetupOptions) =>
    runCommandAction(runtime, async () => {
      await runGatewaySetup(runtime, setup, options);
    }),
  );
  configureCommandIo(setup, runtime);
  return setup;
}

export interface GatewaySetupResult {
  projectId?: string;
  apiKey: string;
  apiUrl?: string;
}

/**
 * Run the Gateway setup flow for an already-parsed `setup gateway` command.
 * Returns the resolved credential so an interactive multi-path setup can pass it
 * to hook installation without re-reading the profile.
 */
export async function runGatewaySetup(
  runtime: CliRuntime,
  command: Command,
  options: GatewaySetupOptions,
): Promise<GatewaySetupResult | undefined> {
  const client = await createApiClient(runtime, command);
  const home = resolveHome(runtime.env);
  const gatewayBaseUrl = resolveGatewayBaseUrl({
    apiUrl: client.resolvedApiUrl,
    env: runtime.env,
    override: options.gatewayUrl,
  });
  const ctx: SetupContext = {
    apiKey: '',
    home,
    env: runtime.env,
    gatewayBaseUrl,
    anthropicBaseUrl: anthropicBaseUrlFor(gatewayBaseUrl),
    defaultModel: DEFAULT_GATEWAY_MODEL,
  };

  const { agents, detection } = await selectAgents({
    requestedIds: options.agent ?? [],
    includeUndetected: options.all,
    ctx,
  });
  if (agents.length === 0) {
    throw new CliCommandInputError(
      'gateway_setup.no_agents',
      'No supported agents detected. Install one first, or pass --agent <id> (or --all) to configure a not-yet-installed agent.',
    );
  }

  const shellRcPath = options.shellRc ?? detectShellRc(home, runtime.env);
  const reusedKey = await recoverStoredKey({ shellRcPath, agents, ctx });
  // A project API key already resolved for this invocation is a valid Gateway
  // credential too; reuse it instead of requiring a session that can mint one.
  const providedKey = client.resolvedProjectApiKey;
  let apiKey = reusedKey ?? providedKey;
  let apiKeySource: 'reused' | 'provided' | 'created' | 'placeholder' = reusedKey
    ? 'reused'
    : providedKey
      ? 'provided'
      : 'created';
  let provisionedKey: { id: string; maskedSecretKey?: string } | undefined;
  if (!apiKey && options.dryRun) {
    // A preview must have no side effects: show a placeholder instead of minting.
    apiKey = SETUP_KEY_PLACEHOLDER;
    apiKeySource = 'placeholder';
  } else if (!apiKey) {
    client.requireProjectId();
    const created = await client.projectApiKeys.createProjectApiKey<{
      id: string;
      secretKey: string;
      maskedSecretKey?: string;
    }>({ name: options.keyName ?? 'gateway-setup' });
    if (!created.secretKey) {
      throw new CliCommandInputError(
        'gateway_setup.key_without_secret',
        'The API key creation response did not include a secret key.',
      );
    }
    apiKey = created.secretKey;
    provisionedKey = { id: created.id, maskedSecretKey: created.maskedSecretKey };
  }

  const setupCtx: SetupContext = { ...ctx, apiKey };
  const { plan, rawChanges } = await buildSetupPlan(agents, setupCtx, options.shellRc);

  const failed = plan.changes.filter((change) => change.status === 'error');
  if (failed.length > 0) {
    throw new CliCommandInputError(
      'gateway_setup.config_parse_failed',
      `Cannot rewrite ${failed.map((change) => change.path).join(', ')}: ${failed
        .map((change) => change.error)
        .join('; ')}`,
    );
  }

  const result: GatewaySetupResult = {
    ...(client.resolvedProjectId ? { projectId: client.resolvedProjectId } : {}),
    apiKey,
    apiUrl: client.resolvedApiUrl,
  };

  if (options.dryRun) {
    writeSuccess(runtime, {
      dryRun: true,
      detection,
      apiKeySource,
      ...(provisionedKey ? { provisionedKey } : {}),
      ...plan,
    });
    return;
  }

  const applied = await applySetupPlan(rawChanges, { backup: options.backup });
  writeSuccess(runtime, {
    dryRun: false,
    detection,
    apiKeySource,
    ...(provisionedKey ? { provisionedKey } : {}),
    applied,
    ...plan,
  });
  return result;
}
