import { Command, InvalidArgumentError } from 'commander';
import { parseBooleanString, parsePositiveInteger } from '../parsing.js';
import {
  ALL_API_KEY_CAPABILITIES,
  isApiKeyCapability,
  type ApiKeyCapability,
} from '@provon/auth/credentials/api-key-capabilities';
import {
  GATEWAY_USAGE_METRICS,
  GATEWAY_USAGE_MODES,
  GATEWAY_USAGE_WINDOW_POLICIES,
  type GatewayUsageMetric,
  type GatewayUsageMode,
  type GatewayUsageWindowPolicy,
} from '@provon/gateway/usage/limits';
import { CliCommandInputError } from '../cli-errors.js';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

interface CreateApiKeyOptions {
  name?: string;
  capabilities?: ApiKeyCapability[];
  scope?: 'org' | 'project';
}

interface RenameApiKeyOptions {
  name?: string;
}

interface UsagePolicyOptions {
  model?: string;
  metric: GatewayUsageMetric;
  mode: GatewayUsageMode;
  limit: number;
  window: GatewayUsageWindowPolicy;
  customWindowSeconds?: number;
  enabled?: boolean;
}

interface UpdateUsagePolicyOptions {
  limit?: number;
  window?: GatewayUsageWindowPolicy;
  customWindowSeconds?: number;
  enabled?: boolean;
}

function parseScope(value: string): 'org' | 'project' {
  if (value === 'org' || value === 'project') return value;
  throw new InvalidArgumentError('scope must be org or project');
}

export function registerApiKeyCommands(program: Command, runtime: CliRuntime): void {
  const apiKeys = new Command('api-keys').description(
    'Manage organization API keys and usage policies.',
  );
  configureCommandIo(apiKeys, runtime);

  const list = apiKeys.command('list').description('List project API keys.');
  list.action(() =>
    runApiAction(runtime, list, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.projectApiKeys.getProjectApiKeysView<unknown>());
    }),
  );

  const create = apiKeys
    .command('create')
    .description('Create an API key (organization-scoped by default).')
    .option('--name <name>', 'human-readable key name')
    .option(
      '--capabilities <list>',
      'comma-separated capabilities; omit for all',
      parseCapabilities,
    )
    .option(
      '--scope <org|project>',
      'key scope: org reaches every project, project is restricted to one',
      parseScope,
    );
  create.action((options: CreateApiKeyOptions) =>
    runApiAction(runtime, create, async (client) => {
      client.requireProjectId();
      const scope = options.scope ?? 'org';
      const body: Record<string, unknown> = { scope };
      if (options.name) body.name = options.name;
      if (options.capabilities) body.capabilities = options.capabilities;
      if (scope === 'project') body.projectId = client.requireProjectId();
      writeSuccess(runtime, await client.projectApiKeys.createProjectApiKey<unknown>(body));
    }),
  );

  const update = apiKeys
    .command('rename')
    .description('Rename an API key.')
    .argument('<key-id>', 'API key id')
    .option('--name <name>', 'human-readable key name');
  update.action((keyId: string, options: RenameApiKeyOptions) =>
    runApiAction(runtime, update, async (client) => {
      client.requireProjectId();
      if (options.name === undefined) {
        throw new CliCommandInputError('api_keys.empty_update', 'Provide --name.');
      }
      writeSuccess(
        runtime,
        await client.projectApiKeys.renameProjectApiKey<unknown>(keyId, { name: options.name }),
      );
    }),
  );

  const revoke = apiKeys
    .command('revoke')
    .description('Revoke a project API key.')
    .argument('<key-id>', 'API key id');
  revoke.action((keyId: string) =>
    runApiAction(runtime, revoke, async (client) => {
      client.requireProjectId();
      await client.projectApiKeys.revokeProjectApiKey<unknown>(keyId);
      writeSuccess(runtime, { keyId, revoked: true });
    }),
  );

  const policies = apiKeys.command('usage-policies').description('Manage API key usage policies.');
  configureCommandIo(policies, runtime);

  const createPolicy = policies
    .command('create')
    .description('Create a usage policy for an API key.')
    .argument('<key-id>', 'API key id')
    .option('--model <model>', 'limit applies to this model only; omit to limit the whole key')
    .requiredOption('--metric <metric>', 'requests, tokens, or cost_usd', parseMetric)
    .requiredOption('--mode <mode>', 'rate_limit or budget', parseMode)
    .requiredOption('--limit <n>', 'limit value', parsePositiveInteger)
    .requiredOption(
      '--window <policy>',
      'minute, hour, day, week, month, quarter, year, custom, or lifetime',
      parseWindowPolicy,
    )
    .option('--custom-window-seconds <n>', 'custom window in seconds', parsePositiveInteger)
    .option('--enabled', 'enable policy', true);
  createPolicy.action((keyId: string, options: UsagePolicyOptions) =>
    runApiAction(runtime, createPolicy, async (client) => {
      client.requireProjectId();
      const body: Record<string, unknown> = {
        metric: options.metric,
        mode: options.mode,
        limitValue: options.limit,
        windowPolicy: options.window,
        enabled: options.enabled !== false,
      };
      if (options.model) body.model = options.model;
      if (options.customWindowSeconds !== undefined) {
        body.customWindowSeconds = options.customWindowSeconds;
      }
      writeSuccess(
        runtime,
        await client.projectApiKeys.createProjectApiKeyUsagePolicy<unknown>(keyId, body),
      );
    }),
  );

  const updatePolicy = policies
    .command('update')
    .description('Update a usage policy.')
    .argument('<key-id>', 'API key id')
    .argument('<policy-id>', 'policy id')
    .option('--limit <n>', 'limit value', parsePositiveInteger)
    .option(
      '--window <policy>',
      'minute, hour, day, week, month, quarter, year, custom, or lifetime',
      parseWindowPolicy,
    )
    .option('--custom-window-seconds <n>', 'custom window in seconds', parsePositiveInteger)
    .option('--enabled <bool>', 'true or false', parseBooleanString);
  updatePolicy.action((keyId: string, policyId: string, options: UpdateUsagePolicyOptions) =>
    runApiAction(runtime, updatePolicy, async (client) => {
      client.requireProjectId();
      const body: Record<string, unknown> = {};
      if (options.limit !== undefined) body.limitValue = options.limit;
      if (options.window !== undefined) body.windowPolicy = options.window;
      if (options.customWindowSeconds !== undefined) {
        body.customWindowSeconds = options.customWindowSeconds;
      }
      if (options.enabled !== undefined) body.enabled = options.enabled;
      if (Object.keys(body).length === 0) {
        throw new CliCommandInputError(
          'api_keys.empty_policy_update',
          'Provide at least one field to update.',
        );
      }
      writeSuccess(
        runtime,
        await client.projectApiKeys.updateProjectApiKeyUsagePolicy<unknown>(keyId, policyId, body),
      );
    }),
  );

  const deletePolicy = policies
    .command('delete')
    .description('Delete a usage policy.')
    .argument('<key-id>', 'API key id')
    .argument('<policy-id>', 'policy id');
  deletePolicy.action((keyId: string, policyId: string) =>
    runApiAction(runtime, deletePolicy, async (client) => {
      client.requireProjectId();
      await client.projectApiKeys.deleteProjectApiKeyUsagePolicy<unknown>(keyId, policyId);
      writeSuccess(runtime, { keyId, policyId, deleted: true });
    }),
  );

  program.addCommand(apiKeys);
}

function parseCapabilities(value: string): ApiKeyCapability[] {
  const capabilities = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  // Validated against every capability, not the default subset: the default is
  // what a key gets when none are named, and checking against it silently
  // rejected the six grantable capabilities outside it.
  for (const capability of capabilities) {
    if (!isApiKeyCapability(capability)) {
      throw new InvalidArgumentError(
        `expected comma-separated capabilities from: ${ALL_API_KEY_CAPABILITIES.join(', ')}`,
      );
    }
  }
  return capabilities as ApiKeyCapability[];
}

function parseMetric(value: string): GatewayUsageMetric {
  if ((GATEWAY_USAGE_METRICS as readonly string[]).includes(value)) {
    return value as GatewayUsageMetric;
  }
  throw new InvalidArgumentError(`expected one of: ${GATEWAY_USAGE_METRICS.join(', ')}`);
}

function parseMode(value: string): GatewayUsageMode {
  if ((GATEWAY_USAGE_MODES as readonly string[]).includes(value)) {
    return value as GatewayUsageMode;
  }
  throw new InvalidArgumentError(`expected one of: ${GATEWAY_USAGE_MODES.join(', ')}`);
}

function parseWindowPolicy(value: string): GatewayUsageWindowPolicy {
  if ((GATEWAY_USAGE_WINDOW_POLICIES as readonly string[]).includes(value)) {
    return value as GatewayUsageWindowPolicy;
  }
  throw new InvalidArgumentError(`expected one of: ${GATEWAY_USAGE_WINDOW_POLICIES.join(', ')}`);
}

export {}; // ensure this module is treated as a module
