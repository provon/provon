import { readFile } from 'node:fs/promises';
import { Command, InvalidArgumentError } from 'commander';
import { parseBooleanString } from '../parsing.js';
import {
  GATEWAY_PROVIDER_FEATURES,
  type GatewayProviderEndpoint,
  type GatewayProviderFeature,
} from '@provon/gateway/providers/types';
import { CliCommandInputError } from '../cli-errors.js';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

interface ProviderKeyCreateOptions {
  provider: string;
  driver?: string;
  custom?: boolean;
  displayName: string;
  apiKey?: string;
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
  apiKey?: string;
  baseUrl?: string;
  enabled?: boolean;
  priority?: number;
  timeoutMs?: number;
}

interface ProviderConnectionTestOptions {
  provider: string;
  endpointUrl: string;
  model: string;
  apiKey?: string;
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
          ...(options.includeDisabled ? { includeDisabled: true } : {}),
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
          ...(options.includeDisabled ? { includeDisabled: true } : {}),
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
    .option('--api-key <key>', 'upstream API key')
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
      if (options.apiKey) body.apiKey = options.apiKey;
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
    .option('--api-key <key>', 'upstream API key')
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
          ...(options.apiKey ? { apiKey: options.apiKey } : {}),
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
    .option('--api-key <key>', 'rotate upstream API key')
    .option('--base-url <url>', 'custom base URL')
    .option('--enabled', 'enable the key')
    .option('--disabled', 'disable the key')
    .option('--priority <n>', 'routing priority', parseInteger)
    .option('--timeout-ms <n>', 'request timeout in milliseconds', parseInteger);
  updateProvider.action(
    (keyId: string, options: ProviderKeyUpdateOptions & { disabled?: boolean }) =>
      runApiAction(runtime, updateProvider, async (client) => {
        client.requireProjectId();
        const body: Record<string, unknown> = {};
        if (options.displayName !== undefined) body.displayName = options.displayName;
        if (options.apiKey !== undefined) body.apiKey = options.apiKey;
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
      writeSuccess(runtime, { guardrails: await client.getGatewayGuardrails<unknown>() });
    }),
  );

  const setGuardrailsMode = guardrails
    .command('set-mode')
    .description('Set guardrails mode without changing configured rules.')
    .argument('<mode>', 'off, audit, or enforce', parseGuardrailMode);
  setGuardrailsMode.action((mode: string) =>
    runApiAction(runtime, setGuardrailsMode, async (client) => {
      client.requireProjectId();
      const profile = await client.getGatewayGuardrails<Record<string, unknown>>();
      writeSuccess(runtime, await client.updateGatewayGuardrails<unknown>({ ...profile, mode }));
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
      writeSuccess(runtime, await client.updateGatewayGuardrails<unknown>(body));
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

function parseGuardrailMode(value: string): string {
  if (value === 'off' || value === 'audit' || value === 'enforce') return value;
  throw new InvalidArgumentError('expected off, audit, or enforce');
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
