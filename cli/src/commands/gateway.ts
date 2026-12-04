import { readFile } from 'node:fs/promises';
import { Command, InvalidArgumentError } from 'commander';
import { parseBooleanString } from '../parsing.js';
import {
  GATEWAY_PROVIDER_FEATURES,
  type GatewayProviderEndpoint,
  type GatewayProviderFeature,
} from '@provon/gateway/providers/types';
import type { CliApiClient } from '../api-client.js';
import { CliCommandInputError } from '../cli-errors.js';
import { resolveSecretInput } from '../secret-input.js';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

interface ProviderKeyCreateOptions {
  provider: string;
  driver?: string;
  custom?: boolean;
  displayName: string;
  upstreamApiKey?: string;
  upstreamApiKeyStdin?: boolean;
  baseUrl?: string;
  endpointUrl?: string;
  responsesMode?: string;
  responsesEndpointUrl?: string;
  enabled?: boolean;
  priority?: number;
  timeoutMs?: number;
}

interface ProviderKeyUpdateOptions {
  displayName?: string;
  upstreamApiKey?: string;
  upstreamApiKeyStdin?: boolean;
  baseUrl?: string;
  enabled?: boolean;
  priority?: number;
  timeoutMs?: number;
}

interface ProviderConnectionTestOptions {
  provider: string;
  endpointUrl: string;
  model: string;
  upstreamApiKey?: string;
  authHeader?: string;
  noAuth?: boolean;
}

interface ModelBindingOptions {
  gatewayModelId: string;
  upstreamModelId?: string;
  endpointTypes?: string;
  features?: string;
  enabled?: boolean;
}

interface JsonCommandOptions {
  file?: string;
}

const GUARDRAIL_TEST_ENDPOINTS = ['chat-completions', 'responses', 'messages'] as const;
type GuardrailTestEndpoint = (typeof GUARDRAIL_TEST_ENDPOINTS)[number];
type GuardrailTestDirection = 'input' | 'output';
type GuardrailTestTarget = 'input' | 'output' | 'tool_call' | 'tool_result';
type GuardrailTestExpected = 'allow' | 'block';

interface GuardrailTestOptions {
  direction: GuardrailTestDirection;
  sample?: string;
  sampleFile?: string;
  target?: GuardrailTestTarget;
  toolName?: string;
  endpoint?: GuardrailTestEndpoint;
  expected?: GuardrailTestExpected;
  guardrails?: string;
  guardrailsFile?: string;
}

export function registerGatewayCommands(program: Command, runtime: CliRuntime): void {
  const gateway = new Command('gateway').description(
    'Manage AI Gateway provider keys, routing, and guardrails.',
  );
  configureCommandIo(gateway, runtime);

  const status = gateway
    .command('status')
    .description('Show gateway capability matrix and configured providers.');
  status.action(() =>
    runApiAction(runtime, status, async (client) => {
      client.requireProjectId();
      const [capabilityMatrix, providerCatalog] = await Promise.all([
        client.getGatewayCapabilityMatrix<unknown>({}),
        client.getGatewayProviderCatalog<unknown>(),
      ]);
      writeSuccess(runtime, { capabilityMatrix, providerCatalog });
    }),
  );

  const providers = gateway.command('providers').description('Manage Gateway provider keys.');
  configureCommandIo(providers, runtime);

  const listProviders = providers
    .command('list')
    .description('List configured provider keys.')
    .option('--provider <provider>', 'filter by provider id')
    .option('--include-disabled', 'include disabled keys');
  listProviders.action((options: { provider?: string; includeDisabled?: boolean }) =>
    runApiAction(runtime, listProviders, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.listGatewayProviderKeys<unknown>({
          ...(options.provider ? { provider: options.provider } : {}),
          includeDisabled: options.includeDisabled === true,
        }),
      );
    }),
  );

  const getProvider = providers
    .command('get')
    .description('Show a single configured provider key and its model bindings.')
    .argument('<key-id>', 'provider key id')
    .option('--include-disabled', 'include disabled bindings');
  getProvider.action((keyId: string, options: { includeDisabled?: boolean }) =>
    runApiAction(runtime, getProvider, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.getGatewayProviderKey<unknown>(keyId, {
          includeDisabled: options.includeDisabled === true,
        }),
      );
    }),
  );

  const createProvider = providers
    .command('create')
    .description('Create a provider key.')
    .requiredOption('--provider <provider>', 'provider id')
    .option('--custom', 'create a project-defined provider')
    .option('--driver <driver>', 'protocol driver for a custom provider', 'openai-compatible')
    .requiredOption('--display-name <name>', 'display name')
    .option('--upstream-api-key <key>', 'upstream provider API key')
    .option('--upstream-api-key-stdin', 'read the upstream provider API key from stdin')
    .option('--base-url <url>', 'custom base URL')
    .option('--endpoint-url <url>', 'exact Chat Completions endpoint URL')
    .option(
      '--responses-mode <mode>',
      'Responses support: disabled, native, or bridge-chat-completions',
      'disabled',
    )
    .option('--responses-endpoint-url <url>', 'exact native Responses endpoint URL')
    .option('--enabled', 'enable the key', true)
    .option('--priority <n>', 'routing priority', parseInteger)
    .option('--timeout-ms <n>', 'request timeout in milliseconds', parseInteger);
  createProvider.action((options: ProviderKeyCreateOptions) =>
    runApiAction(runtime, createProvider, async (client) => {
      client.requireProjectId();
      const upstreamApiKey = await optionalSecret(runtime, options);
      const body: Record<string, unknown> = {
        provider: options.provider,
        displayName: options.displayName,
        enabled: options.enabled !== false,
      };
      if (options.custom) {
        const endpointUrl = options.endpointUrl ?? options.baseUrl;
        if (!endpointUrl) {
          throw new CliCommandInputError(
            'gateway.custom_endpoint_required',
            'Custom providers require --endpoint-url or --base-url.',
          );
        }
        const responsesMode = parseResponsesMode(options.responsesMode);
        if (options.endpointUrl && responsesMode === 'native' && !options.responsesEndpointUrl) {
          throw new CliCommandInputError(
            'gateway.responses_endpoint_required',
            'Native Responses mode with --endpoint-url requires --responses-endpoint-url.',
          );
        }
        const endpointBridges =
          responsesMode === 'bridge-chat-completions'
            ? { responses: 'chat-completions' as const }
            : undefined;
        body.providerKind = 'custom';
        body.driverId = options.driver ?? 'openai-compatible';
        body.endpointConfig = options.endpointUrl
          ? {
              mode: 'exact-url',
              endpointUrls: {
                'chat-completions': options.endpointUrl,
                ...(responsesMode === 'native' && options.responsesEndpointUrl
                  ? { responses: options.responsesEndpointUrl }
                  : {}),
              },
              ...(endpointBridges ? { endpointBridges } : {}),
            }
          : {
              mode: 'base-url',
              baseUrl: options.baseUrl,
              enabledEndpoints: [
                'chat-completions',
                ...(responsesMode === 'native' ? ['responses'] : []),
              ],
              ...(endpointBridges ? { endpointBridges } : {}),
            };
        body.authScheme = { kind: 'bearer' };
      }
      if (upstreamApiKey !== undefined) body.apiKey = upstreamApiKey;
      if (options.baseUrl && !options.custom) body.baseUrl = options.baseUrl;
      if (options.priority !== undefined) body.priority = options.priority;
      if (options.timeoutMs !== undefined) body.timeoutMs = options.timeoutMs;
      writeSuccess(runtime, await client.createGatewayProviderKey<unknown>(body));
    }),
  );

  const testProvider = providers
    .command('test')
    .description('Test a custom OpenAI-compatible endpoint.')
    .requiredOption('--provider <provider>', 'custom provider id')
    .requiredOption('--endpoint-url <url>', 'exact Chat Completions endpoint URL')
    .requiredOption('--model <model>', 'upstream model id')
    .option('--upstream-api-key <key>', 'upstream provider API key')
    .option('--auth-header <name>', 'send the API key in this header')
    .option('--no-auth', 'do not send authentication');
  testProvider.action((options: ProviderConnectionTestOptions) =>
    runApiAction(runtime, testProvider, async (client) => {
      client.requireProjectId();
      const authScheme = options.noAuth
        ? { kind: 'none' }
        : options.authHeader
          ? { kind: 'header', name: options.authHeader }
          : { kind: 'bearer' };
      writeSuccess(
        runtime,
        await client.testGatewayProviderConnection<unknown>({
          provider: options.provider,
          providerKind: 'custom',
          driverId: 'openai-compatible',
          displayName: options.provider,
          endpointConfig: {
            mode: 'exact-url',
            endpointUrls: { 'chat-completions': options.endpointUrl },
          },
          authScheme,
          ...(options.upstreamApiKey ? { apiKey: options.upstreamApiKey } : {}),
          model: options.model,
        }),
      );
    }),
  );

  const updateProvider = providers
    .command('update')
    .description('Update a provider key.')
    .argument('<key-id>', 'provider key id')
    .option('--display-name <name>', 'display name')
    .option('--upstream-api-key <key>', 'rotate upstream provider API key')
    .option('--upstream-api-key-stdin', 'read the rotated upstream provider API key from stdin')
    .option('--base-url <url>', 'custom base URL')
    .option('--enabled', 'enable the key')
    .option('--disabled', 'disable the key')
    .option('--priority <n>', 'routing priority', parseInteger)
    .option('--timeout-ms <n>', 'request timeout in milliseconds', parseInteger);
  updateProvider.action(
    (keyId: string, options: ProviderKeyUpdateOptions & { disabled?: boolean }) =>
      runApiAction(runtime, updateProvider, async (client) => {
        client.requireProjectId();
        const upstreamApiKey = await optionalSecret(runtime, options);
        const body: Record<string, unknown> = {};
        if (options.displayName !== undefined) body.displayName = options.displayName;
        if (upstreamApiKey !== undefined) body.apiKey = upstreamApiKey;
        if (options.baseUrl !== undefined) body.baseUrl = options.baseUrl;
        if (options.enabled === true) body.enabled = true;
        if (options.disabled === true) body.enabled = false;
        if (options.priority !== undefined) body.priority = options.priority;
        if (options.timeoutMs !== undefined) body.timeoutMs = options.timeoutMs;
        if (Object.keys(body).length === 0) {
          throw new CliCommandInputError(
            'gateway.empty_update',
            'Provide at least one field to update.',
          );
        }
        writeSuccess(runtime, await client.updateGatewayProviderKey<unknown>(keyId, body));
      }),
  );

  const deleteProvider = providers
    .command('delete')
    .description('Delete a provider key.')
    .argument('<key-id>', 'provider key id');
  deleteProvider.action((keyId: string) =>
    runApiAction(runtime, deleteProvider, async (client) => {
      client.requireProjectId();
      await client.deleteGatewayProviderKey<unknown>(keyId);
      writeSuccess(runtime, { keyId, deleted: true });
    }),
  );

  const setEnabled = providers
    .command('set-enabled')
    .description('Enable or disable a provider key.')
    .argument('<key-id>', 'provider key id')
    .argument('<enabled>', 'true or false', parseBooleanString);
  setEnabled.action((keyId: string, enabled: boolean) =>
    runApiAction(runtime, setEnabled, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.updateGatewayProviderKeyEnabled<unknown>(keyId, { enabled }),
      );
    }),
  );

  const reorderProviders = providers
    .command('reorder')
    .description('Reorder provider keys by id.')
    .argument('<key-ids...>', 'ordered key ids');
  reorderProviders.action((keyIds: string[]) =>
    runApiAction(runtime, reorderProviders, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.reorderGatewayProviderKeys<unknown>({ orderedKeyIds: keyIds }),
      );
    }),
  );

  const bindModel = providers
    .command('bind-model')
    .description('Bind a Gateway model to an upstream model for a provider key.')
    .argument('<key-id>', 'provider key id')
    .requiredOption('--gateway-model-id <id>', 'Gateway model id')
    .option('--upstream-model-id <id>', 'upstream provider model id')
    .option('--endpoints <list>', 'comma-separated endpoint types')
    .option('--features <list>', 'comma-separated provider features')
    .option('--enabled', 'enable binding', true);
  bindModel.action((keyId: string, options: ModelBindingOptions) =>
    runApiAction(runtime, bindModel, async (client) => {
      client.requireProjectId();
      const body: Record<string, unknown> = {
        gatewayModelId: options.gatewayModelId,
        enabled: options.enabled !== false,
      };
      if (options.upstreamModelId) body.upstreamModelId = options.upstreamModelId;
      if (options.endpointTypes) {
        body.endpointTypes = options.endpointTypes
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean) as GatewayProviderEndpoint[];
      }
      if (options.features) {
        body.features = parseFeatures(options.features);
      }
      writeSuccess(
        runtime,
        await client.upsertGatewayProviderKeyModelBinding<unknown>(keyId, body),
      );
    }),
  );

  const unbindModel = providers
    .command('unbind-model')
    .description('Remove a model binding from a provider key.')
    .argument('<key-id>', 'provider key id')
    .argument('<binding-id>', 'binding id');
  unbindModel.action((keyId: string, bindingId: string) =>
    runApiAction(runtime, unbindModel, async (client) => {
      client.requireProjectId();
      await client.deleteGatewayProviderKeyModelBinding<unknown>(keyId, bindingId);
      writeSuccess(runtime, { keyId, bindingId, deleted: true });
    }),
  );

  const manifest = gateway
    .command('model-selection')
    .description('Show the model selection manifest.')
    .option('--endpoint <endpoint>', 'endpoint filter')
    .option('--features <list>', 'comma-separated features');
  manifest.action((options: { endpoint?: string; features?: string }) =>
    runApiAction(runtime, manifest, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.getGatewayModelSelectionManifest<unknown>({
          ...(options.endpoint ? { endpoint: options.endpoint as GatewayProviderEndpoint } : {}),
          ...(options.features ? { features: parseFeatures(options.features).join(',') } : {}),
        }),
      );
    }),
  );

  const modelPrices = gateway.command('model-prices').description('Inspect project model pricing.');
  configureCommandIo(modelPrices, runtime);

  const listModelPrices = modelPrices
    .command('list')
    .description('List the resolved pricing catalog for the project.');
  listModelPrices.action(() =>
    runApiAction(runtime, listModelPrices, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.listModelPrices<unknown>());
    }),
  );

  const matchModelPrice = modelPrices
    .command('match')
    .description('Match one model id against the resolved pricing catalog.')
    .argument('<model>', 'model id without a provider prefix')
    .option('--provider <provider>', 'provider id for provider-specific prices');
  matchModelPrice.action((model: string, options: { provider?: string }) =>
    runApiAction(runtime, matchModelPrice, async (client) => {
      client.requireProjectId();
      writeSuccess(
        runtime,
        await client.matchModelPrice<unknown>({
          model,
          ...(options.provider ? { providerId: options.provider } : {}),
        }),
      );
    }),
  );

  const settings = gateway.command('settings').description('Manage Gateway settings.');
  configureCommandIo(settings, runtime);

  const getSettings = settings.command('get').description('Show Gateway settings.');
  getSettings.action(() =>
    runApiAction(runtime, getSettings, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.getGatewaySettings<unknown>());
    }),
  );

  const updateSettings = settings
    .command('update')
    .description('Update Gateway settings from a JSON file or inline JSON.')
    .argument('[json]', 'inline JSON; omit when using --file')
    .option('--file <path>', 'path to JSON file');
  updateSettings.action((json: string | undefined, options: JsonCommandOptions) =>
    runApiAction(runtime, updateSettings, async (client) => {
      client.requireProjectId();
      const body = await loadJsonInput(json, options.file, 'settings');
      writeSuccess(runtime, await client.updateGatewaySettings<unknown>(body));
    }),
  );

  const deleteSettings = settings.command('delete').description('Delete Gateway settings.');
  deleteSettings.action(() =>
    runApiAction(runtime, deleteSettings, async (client) => {
      client.requireProjectId();
      await client.deleteGatewaySettings<unknown>();
      writeSuccess(runtime, { deleted: true });
    }),
  );

  const routing = gateway.command('routing').description('Manage Gateway routing.');
  configureCommandIo(routing, runtime);

  const getModelPolicies = routing
    .command('get')
    .description('Show Gateway routing configuration (model policies and auto-router).');
  getModelPolicies.action(() =>
    runApiAction(runtime, getModelPolicies, async (client) => {
      client.requireProjectId();
      const settings = (await client.getGatewaySettings<{
        config?: { modelPolicies?: unknown; autoRouter?: unknown };
      }>()) as {
        config?: { modelPolicies?: unknown; autoRouter?: unknown };
      };
      writeSuccess(runtime, {
        modelPolicies: settings.config?.modelPolicies ?? null,
        autoRouter: settings.config?.autoRouter ?? null,
      });
    }),
  );

  const updateModelPolicies = routing
    .command('model-policies')
    .description('Update Gateway model policy rules.')
    .argument('[json]', 'inline JSON; omit when using --file')
    .option('--file <path>', 'path to JSON file');
  updateModelPolicies.action((json: string | undefined, options: JsonCommandOptions) =>
    runApiAction(runtime, updateModelPolicies, async (client) => {
      client.requireProjectId();
      const modelPolicies = await loadJsonInput(json, options.file, 'modelPolicies');
      writeSuccess(runtime, await client.updateGatewayModelPolicies<unknown>({ modelPolicies }));
    }),
  );

  const updateAutoRouter = routing
    .command('auto-router')
    .description('Update Gateway auto-router configuration.')
    .argument('[json]', 'inline JSON; omit when using --file')
    .option('--file <path>', 'path to JSON file');
  updateAutoRouter.action((json: string | undefined, options: JsonCommandOptions) =>
    runApiAction(runtime, updateAutoRouter, async (client) => {
      client.requireProjectId();
      const autoRouter = await loadJsonInput(json, options.file, 'autoRouter');
      writeSuccess(runtime, await client.updateGatewayAutoRouter<unknown>({ autoRouter }));
    }),
  );

  const guardrails = gateway.command('guardrails').description('Manage Gateway guardrails.');
  configureCommandIo(guardrails, runtime);

  const getGuardrails = guardrails.command('get').description('Show the guardrail profile.');
  getGuardrails.action(() =>
    runApiAction(runtime, getGuardrails, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await readGuardrailProfile(client));
    }),
  );

  const setGuardrailsMode = guardrails
    .command('set-mode')
    .description('Set guardrails mode without changing configured rules.')
    .argument('<mode>', 'off, audit, or enforce', parseGuardrailMode);
  setGuardrailsMode.action((mode: string) =>
    runApiAction(runtime, setGuardrailsMode, async (client) => {
      client.requireProjectId();
      const profile = await readGuardrailProfile(client);
      writeSuccess(runtime, await writeGuardrailProfile(client, { ...profile, mode }));
    }),
  );

  const updateGuardrails = guardrails
    .command('update')
    .description('Replace the guardrail profile from JSON.')
    .argument('[json]', 'inline JSON; omit when using --file')
    .option('--file <path>', 'path to JSON file');
  updateGuardrails.action((json: string | undefined, options: JsonCommandOptions) =>
    runApiAction(runtime, updateGuardrails, async (client) => {
      client.requireProjectId();
      const body = await loadJsonInput(json, options.file, 'guardrails');
      const profile = guardrailProfileDocument(body);
      writeSuccess(runtime, await writeGuardrailProfile(client, profile));
    }),
  );

  const rules = guardrails
    .command('rules')
    .description('Inspect and edit individual guardrail rules.');
  configureCommandIo(rules, runtime);

  const listRules = rules.command('list').description('List the configured guardrail rules.');
  listRules.action(() =>
    runApiAction(runtime, listRules, async (client) => {
      client.requireProjectId();
      const profile = await readGuardrailProfile(client);
      writeSuccess(runtime, { mode: profile.mode, rules: profile.rules });
    }),
  );

  const addRule = rules
    .command('add')
    .description('Add a guardrail rule to the current profile.')
    .argument('<rule>', 'guardrail rule id, e.g. pii or injection')
    .option('--action <action>', 'audit, block, or transform', 'audit')
    .option('--params <json>', 'rule parameter JSON object', '{}')
    .option('--disabled', 'add the rule disabled');
  addRule.action((rule: string, options: { action: string; params: string; disabled?: boolean }) =>
    runApiAction(runtime, addRule, async (client) => {
      client.requireProjectId();
      const profile = await readGuardrailProfile(client);
      if (profile.rules.some((entry) => entry.rule === rule)) {
        throw new CliCommandInputError(
          'gateway.guardrail_rule_exists',
          `Guardrail rule "${rule}" is already configured. Use "gateway guardrails rules enable ${rule}" or update its JSON profile.`,
        );
      }
      const entry = {
        rule,
        enabled: options.disabled !== true,
        action: parseGuardrailAction(options.action),
        params: parseJsonObject(options.params, '--params'),
      };
      writeSuccess(
        runtime,
        await writeGuardrailProfile(client, {
          ...profile,
          rules: [...profile.rules, entry],
        }),
      );
    }),
  );

  const removeRule = rules
    .command('remove')
    .description('Remove a guardrail rule from the current profile.')
    .argument('<rule>', 'guardrail rule id');
  removeRule.action((rule: string) =>
    runApiAction(runtime, removeRule, async (client) => {
      client.requireProjectId();
      const profile = await readGuardrailProfile(client);
      const remaining = profile.rules.filter((entry) => entry.rule !== rule);
      if (remaining.length === profile.rules.length) {
        throw new CliCommandInputError(
          'gateway.guardrail_rule_not_found',
          `Guardrail rule "${rule}" is not configured.`,
        );
      }
      writeSuccess(runtime, await writeGuardrailProfile(client, { ...profile, rules: remaining }));
    }),
  );

  for (const [name, enabled] of [
    ['enable', true],
    ['disable', false],
  ] as const) {
    const command = rules
      .command(name)
      .description(`${enabled ? 'Enable' : 'Disable'} a configured guardrail rule.`)
      .argument('<rule>', 'guardrail rule id');
    command.action((rule: string) =>
      runApiAction(runtime, command, async (client) => {
        client.requireProjectId();
        const profile = await readGuardrailProfile(client);
        if (!profile.rules.some((entry) => entry.rule === rule)) {
          throw new CliCommandInputError(
            'gateway.guardrail_rule_not_found',
            `Guardrail rule "${rule}" is not configured.`,
          );
        }
        const updated = profile.rules.map((entry) =>
          entry.rule === rule ? { ...entry, enabled } : entry,
        );
        writeSuccess(runtime, await writeGuardrailProfile(client, { ...profile, rules: updated }));
      }),
    );
  }

  const testGuardrails = guardrails
    .command('test')
    .description('Test a sample against the saved or a candidate guardrail profile.')
    .requiredOption('--direction <direction>', 'input or output', parseGuardrailDirection)
    .option('--sample <text>', 'inline sample text')
    .option('--sample-file <path>', 'read the sample from a file')
    .option('--target <target>', 'input, output, tool_call, or tool_result', parseGuardrailTarget)
    .option('--tool-name <name>', 'tool name for tool_call and tool_result')
    .option(
      '--endpoint <endpoint>',
      'chat-completions, responses, or messages',
      parseGuardrailEndpoint,
    )
    .option('--expected <result>', 'allow or block', parseGuardrailExpected)
    .option('--guardrails <json>', 'candidate profile JSON to test instead of the saved profile')
    .option('--guardrails-file <path>', 'read the candidate profile from a file');
  testGuardrails.action((options: GuardrailTestOptions) =>
    runApiAction(runtime, testGuardrails, async (client) => {
      client.requireProjectId();
      const target = options.target ?? options.direction;
      if ((target === 'tool_call' || target === 'tool_result') && !options.toolName?.trim()) {
        throw new CliCommandInputError(
          'gateway.invalid_input',
          '--tool-name is required when --target is tool_call or tool_result.',
        );
      }
      const sample = await loadTextInput(options.sample, options.sampleFile, '--sample');
      const guardrails =
        options.guardrails !== undefined || options.guardrailsFile !== undefined
          ? await loadJsonInput(options.guardrails, options.guardrailsFile, 'guardrails')
          : undefined;
      writeSuccess(
        runtime,
        await client.dryRunGatewayGuardrails<unknown>({
          direction: options.direction,
          target,
          sample: sampleForGuardrailTarget(sample, target),
          ...(options.toolName ? { toolName: options.toolName } : {}),
          ...(options.endpoint ? { endpoint: options.endpoint } : {}),
          ...(options.expected ? { expected: options.expected } : {}),
          ...(guardrails ? { guardrails } : {}),
        }),
      );
    }),
  );

  const observability = gateway
    .command('observability')
    .description('Manage Gateway observability.');
  configureCommandIo(observability, runtime);

  const getObservability = observability
    .command('get')
    .description('Show Gateway observability configuration.');
  getObservability.action(() =>
    runApiAction(runtime, getObservability, async (client) => {
      client.requireProjectId();
      const settings = (await client.getGatewaySettings<{
        config?: { observability?: unknown };
      }>()) as {
        config?: { observability?: unknown };
      };
      writeSuccess(runtime, { observability: settings.config?.observability ?? null });
    }),
  );

  const updateObservability = observability
    .command('update')
    .description('Update observability configuration from JSON.')
    .argument('[json]', 'inline JSON; omit when using --file')
    .option('--file <path>', 'path to JSON file');
  updateObservability.action((json: string | undefined, options: JsonCommandOptions) =>
    runApiAction(runtime, updateObservability, async (client) => {
      client.requireProjectId();
      const body = await loadJsonInput(json, options.file, 'observability');
      writeSuccess(runtime, await client.updateGatewayObservability<unknown>(body));
    }),
  );

  const pause = gateway.command('pause').description('Pause the Gateway.');
  pause.action(() =>
    runApiAction(runtime, pause, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.pauseGateway<unknown>());
    }),
  );

  const resume = gateway.command('resume').description('Resume the Gateway.');
  resume.action(() =>
    runApiAction(runtime, resume, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, await client.resumeGateway<unknown>());
    }),
  );

  program.addCommand(gateway);
}

async function optionalSecret(
  runtime: CliRuntime,
  options: { upstreamApiKey?: string; upstreamApiKeyStdin?: boolean },
): Promise<string | undefined> {
  if (options.upstreamApiKey === undefined && options.upstreamApiKeyStdin !== true) {
    return undefined;
  }
  return resolveSecretInput({
    inline: options.upstreamApiKey,
    fromStdin: options.upstreamApiKeyStdin,
    readStdin: runtime.readStdin,
    label: '--upstream-api-key',
    codePrefix: 'gateway',
  });
}

function parseResponsesMode(
  value: string | undefined,
): 'disabled' | 'native' | 'bridge-chat-completions' {
  const mode = value?.trim() || 'disabled';
  if (mode === 'disabled' || mode === 'native' || mode === 'bridge-chat-completions') {
    return mode;
  }
  throw new CliCommandInputError(
    'gateway.responses_mode_invalid',
    '--responses-mode must be disabled, native, or bridge-chat-completions.',
  );
}

function parseInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new InvalidArgumentError('expected an integer');
  }
  return parsed;
}

interface GuardrailRuleEntry {
  rule: string;
  enabled: boolean;
  action: string;
  params: Record<string, unknown>;
  [key: string]: unknown;
}

interface GuardrailProfileDocument {
  schema?: string;
  mode: string;
  parallelChecks?: boolean;
  rules: GuardrailRuleEntry[];
  [key: string]: unknown;
}

function guardrailProfileDocument(value: unknown): GuardrailProfileDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CliCommandInputError(
      'gateway.invalid_guardrail_profile',
      'The guardrail profile must be a JSON object.',
    );
  }
  const record = value as Record<string, unknown>;
  if (typeof record['mode'] !== 'string' || !record['mode']) {
    throw new CliCommandInputError(
      'gateway.invalid_guardrail_profile',
      'The guardrail profile must include a mode.',
    );
  }
  if (!Array.isArray(record['rules'])) {
    throw new CliCommandInputError(
      'gateway.invalid_guardrail_profile',
      'The guardrail profile must include a rules array.',
    );
  }
  const rules = record['rules'].map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new CliCommandInputError(
        'gateway.invalid_guardrail_profile',
        `rules[${index}] must be an object.`,
      );
    }
    const rule = entry as Record<string, unknown>;
    const ruleId = typeof rule['rule'] === 'string' ? rule['rule'].trim() : '';
    if (!ruleId) {
      throw new CliCommandInputError(
        'gateway.invalid_guardrail_profile',
        `rules[${index}].rule is required.`,
      );
    }
    const params = rule['params'] ?? {};
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      throw new CliCommandInputError(
        'gateway.invalid_guardrail_profile',
        `rules[${index}].params must be a JSON object.`,
      );
    }
    return {
      ...rule,
      rule: ruleId,
      enabled: rule['enabled'] !== false,
      action: typeof rule['action'] === 'string' ? rule['action'] : 'audit',
      params: params as Record<string, unknown>,
    };
  });
  return {
    ...record,
    mode: record['mode'] as string,
    rules,
  };
}

async function readGuardrailProfile(client: CliApiClient): Promise<GuardrailProfileDocument> {
  return guardrailProfileDocument(await client.getGatewayGuardrails<unknown>());
}

async function writeGuardrailProfile(
  client: CliApiClient,
  profile: GuardrailProfileDocument,
): Promise<GuardrailProfileDocument> {
  await client.updateGatewayGuardrails<unknown>({
    ...profile,
    schema: profile.schema ?? 'provon.guardrails/v1',
  });
  return profile;
}

function parseGuardrailMode(value: string): string {
  if (value === 'off' || value === 'audit' || value === 'enforce') return value;
  throw new InvalidArgumentError('expected off, audit, or enforce');
}

function parseGuardrailAction(value: string): string {
  if (value === 'audit' || value === 'block' || value === 'transform') return value;
  throw new InvalidArgumentError('expected audit, block, or transform');
}

function parseJsonObject(value: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to the input error
  }
  throw new CliCommandInputError('gateway.invalid_json', `${label} must be a valid JSON object.`);
}

function parseGuardrailDirection(value: string): GuardrailTestDirection {
  if (value === 'input' || value === 'output') return value;
  throw new InvalidArgumentError('expected input or output');
}

function parseGuardrailTarget(value: string): GuardrailTestTarget {
  if (value === 'input' || value === 'output' || value === 'tool_call' || value === 'tool_result') {
    return value;
  }
  throw new InvalidArgumentError('expected input, output, tool_call, or tool_result');
}

function parseGuardrailEndpoint(value: string): GuardrailTestEndpoint {
  if ((GUARDRAIL_TEST_ENDPOINTS as readonly string[]).includes(value)) {
    return value as GuardrailTestEndpoint;
  }
  throw new InvalidArgumentError(`expected one of: ${GUARDRAIL_TEST_ENDPOINTS.join(', ')}`);
}

function parseGuardrailExpected(value: string): GuardrailTestExpected {
  if (value === 'allow' || value === 'block') return value;
  throw new InvalidArgumentError('expected allow or block');
}

function parseFeatures(value: string): GatewayProviderFeature[] {
  const features = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const feature of features) {
    if (!(GATEWAY_PROVIDER_FEATURES as readonly string[]).includes(feature)) {
      throw new InvalidArgumentError(
        `expected comma-separated features from: ${GATEWAY_PROVIDER_FEATURES.join(', ')}`,
      );
    }
  }
  return features as GatewayProviderFeature[];
}

async function loadTextInput(
  inline: string | undefined,
  file: string | undefined,
  label: string,
): Promise<string> {
  if (inline !== undefined && file !== undefined) {
    throw new CliCommandInputError(
      'gateway.conflicting_input',
      `Provide either ${label} or the matching file option, not both.`,
    );
  }
  const source = file ? await readFile(file, 'utf8') : inline;
  if (source === undefined || source === '') {
    throw new CliCommandInputError(
      'gateway.missing_input',
      `Provide ${label} or the matching file option.`,
    );
  }
  return source;
}

function sampleForGuardrailTarget(sample: string, target: GuardrailTestTarget): unknown {
  if (target === 'tool_call') {
    try {
      return JSON.parse(sample) as unknown;
    } catch {
      throw new CliCommandInputError(
        'gateway.invalid_json',
        '--sample must be valid JSON for tool_call.',
      );
    }
  }
  if (target === 'output' || target === 'tool_result') {
    try {
      return JSON.parse(sample) as unknown;
    } catch {
      return sample;
    }
  }
  return { messages: [{ role: 'user', content: sample }] };
}

async function loadJsonInput(
  inline: string | undefined,
  file: string | undefined,
  label: string,
): Promise<Record<string, unknown>> {
  if (inline && file) {
    throw new CliCommandInputError(
      'gateway.conflicting_input',
      `Provide either inline JSON or --file for ${label}, not both.`,
    );
  }
  const source = file ? await readFile(file, 'utf8') : inline;
  if (source === undefined || source === '') {
    throw new CliCommandInputError(
      'gateway.missing_input',
      `Provide inline JSON or --file for ${label}.`,
    );
  }
  try {
    const parsed = JSON.parse(source) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to error
  }
  throw new CliCommandInputError('gateway.invalid_json', `${label} must be a valid JSON object.`);
}
