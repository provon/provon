import { readFile } from 'node:fs/promises';
import { Command, InvalidArgumentError } from 'commander';
import type {
  CreateMcpServerCredentialInput,
  CreateMcpServerInput,
  ImportOpenApiInput,
  McpConnectionTestResult,
  McpServerCredentialRecord,
  SyncMcpCatalogResult,
  UpdateMcpServerInput,
} from '@provon/api/mcp';
import type { McpGatewaySettings } from '@provon/mcp/gateway-settings';
import type { McpAccessPolicy, McpAction, McpEffect, McpPrincipal } from '@provon/mcp/policies';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpPublishState, McpToolRecord } from '@provon/mcp/tools';
import type { CreateMcpPolicyPayload } from '../api-client/mcp-client.js';
import { CliCommandInputError } from '../cli-errors.js';
import { resolveSecretInput } from '../secret-input.js';
import type { CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

type OutputFormat = 'json' | 'human';

const SOURCE_KINDS = ['mcp', 'openapi'] as const;
const PUBLISH_STATES: readonly McpPublishState[] = ['draft', 'published', 'deprecated', 'archived'];
const EFFECTS: readonly McpEffect[] = ['allow', 'deny'];
const ACTIONS: readonly McpAction[] = ['read', 'invoke'];
const PRINCIPAL_KINDS: readonly McpPrincipal['kind'][] = ['user', 'api_key'];

function parseEnum<T extends string>(value: string, allowed: readonly T[], field: string): T {
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new InvalidArgumentError(`${field} must be one of: ${allowed.join(', ')}.`);
}

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

interface ServerCreateOptions {
  source: (typeof SOURCE_KINDS)[number];
  url?: string;
  specFile?: string;
  enabled?: boolean;
  disabled?: boolean;
}

interface ServerUpdateOptions {
  name?: string;
  url?: string;
  specFile?: string;
  enabled?: boolean;
  disabled?: boolean;
}

interface CredentialAddOptions {
  label: string;
  secret?: string;
  secretStdin?: boolean;
  authMethod?: string;
  enabled?: boolean;
  disabled?: boolean;
}

interface PolicyCreateOptions {
  effect: McpEffect;
  principalKind: McpPrincipal['kind'];
  principalRef: string;
  action: string[];
  server?: string[];
  tool?: string[];
  priority: number;
}

export function registerMcpCommands(program: Command, runtime: CliRuntime): void {
  const mcp = new Command('mcp').description(
    'Manage project-scoped MCP servers, tools, upstream credentials, and access policies.',
  );
  configureCommandIo(mcp, runtime);
  mcp.option('--output <format>', 'output format: json or human (default: json)', 'json');

  const format = (): OutputFormat => (mcp.opts().output === 'human' ? 'human' : 'json');
  const emit = (data: unknown, human: () => string): void => {
    if (format() === 'human') runtime.stdout(`${human()}\n`);
    else writeSuccess(runtime, data);
  };

  // --- Servers -------------------------------------------------------------
  const servers = mcp.command('servers').description('Manage MCP federation servers.');

  const list = servers.command('list').description('List project MCP servers.');
  list.action(() =>
    runApiAction(runtime, list, async (client) => {
      client.requireProjectId();
      const result = await client.mcp.listMcpServers();
      emit(result, () => humanServers(result.servers));
    }),
  );

  const create = servers
    .command('create <display-name>')
    .description('Register an HTTP MCP or OpenAPI server.')
    .option('--source <kind>', `server source: ${SOURCE_KINDS.join(' | ')}`, 'mcp')
    .option('--url <url>', 'upstream HTTP base URL (required for MCP servers)')
    .option('--spec-file <path>', 'path to an OpenAPI spec JSON file (source=openapi)')
    .option('--enabled', 'mark server enabled (default)')
    .option('--disabled', 'mark server disabled');
  create.action((displayName: string, options: ServerCreateOptions) =>
    runApiAction(runtime, create, async (client) => {
      client.requireProjectId();
      const input = await buildCreateServerInput(displayName, options);
      const result = await client.mcp.createMcpServer(input);
      emit(result, () => humanServer(result.server));
    }),
  );

  const update = servers
    .command('update <server-id>')
    .description('Update a registered server.')
    .option('--name <display-name>', 'new display name')
    .option('--url <url>', 'new upstream base URL (pass empty to clear)')
    .option('--spec-file <path>', 'path to a replacement OpenAPI spec JSON file')
    .option('--enabled', 'enable the server')
    .option('--disabled', 'disable the server');
  update.action((serverId: string, options: ServerUpdateOptions) =>
    runApiAction(runtime, update, async (client) => {
      client.requireProjectId();
      const input = await buildUpdateServerInput(options);
      const result = await client.mcp.updateMcpServer(serverId, input);
      emit(result, () => humanServer(result.server));
    }),
  );

  const deleteCmd = servers.command('delete <server-id>').description('Delete a server.');
  deleteCmd.action((serverId: string) =>
    runApiAction(runtime, deleteCmd, async (client) => {
      client.requireProjectId();
      await client.mcp.deleteMcpServer(serverId);
      const data = { id: serverId, deleted: true };
      emit(data, () => `Deleted server ${serverId}.`);
    }),
  );

  const test = servers.command('test <server-id>').description('Test upstream connectivity.');
  test.action((serverId: string) =>
    runApiAction(runtime, test, async (client) => {
      client.requireProjectId();
      const result = await client.mcp.testMcpServer(serverId);
      emit(result, () => humanTestResult(serverId, result));
    }),
  );

  const sync = servers
    .command('sync <server-id>')
    .description('Re-sync the upstream tool catalog.');
  sync.action((serverId: string) =>
    runApiAction(runtime, sync, async (client) => {
      client.requireProjectId();
      const result = await client.mcp.syncMcpServerCatalog(serverId);
      emit(result, () => humanSyncResult(serverId, result));
    }),
  );

  const discover = servers
    .command('discover <server-id>')
    .description(
      'Read-only upstream discovery: list provisional tools without writing the catalog.',
    );
  discover.action((serverId: string) =>
    runApiAction(runtime, discover, async (client) => {
      client.requireProjectId();
      const result = await client.mcp.discoverMcpServer(serverId);
      emit(result, () =>
        result.reachable
          ? `Upstream exposes ${result.tools.length} provisional tool(s). Run \`mcp servers sync\` to persist them.`
          : `Discovery failed${result.message ? `: ${result.message}` : ''}.`,
      );
    }),
  );

  // --- Gateway master switch ------------------------------------------------
  const settings = mcp.command('settings').description('Manage the project MCP tool gateway.');

  const getSettings = settings.command('get').description('Show the MCP tool gateway state.');
  getSettings.action(() =>
    runApiAction(runtime, getSettings, async (client) => {
      client.requireProjectId();
      const result = await client.mcp.getMcpSettings();
      emit(result, () => humanMcpSettings(result.settings));
    }),
  );

  for (const [name, method] of [
    ['pause', 'pauseMcpGateway'],
    ['resume', 'resumeMcpGateway'],
  ] as const) {
    const command = settings
      .command(name)
      .description(`${name === 'pause' ? 'Pause' : 'Resume'} the MCP tool gateway.`);
    command.action(() =>
      runApiAction(runtime, command, async (client) => {
        client.requireProjectId();
        const result = await client.mcp[method]();
        emit(result, () => humanMcpSettings(result.settings));
      }),
    );
  }

  // --- Credentials ---------------------------------------------------------
  const credentials = servers
    .command('credentials')
    .description('Manage static upstream credentials for a server.');

  const credentialList = credentials
    .command('list <server-id>')
    .description('List upstream credentials for a server.');
  credentialList.action((serverId: string) =>
    runApiAction(runtime, credentialList, async (client) => {
      client.requireProjectId();
      const result = await client.mcp.listMcpServerCredentials(serverId);
      emit(result, () => humanCredentials(result.credentials));
    }),
  );

  const credentialAdd = credentials
    .command('add <server-id>')
    .description('Attach an upstream credential to a server (starts as a backup).')
    .requiredOption('--label <label>', 'credential label')
    .option('--secret <secret>', 'credential secret value')
    .option('--secret-stdin', 'read the credential secret from stdin')
    .option(
      '--auth-method <method>',
      'outbound header: authorization_bearer (default) | x_api_key',
      'authorization_bearer',
    )
    .option('--enabled', 'enable credential (default)')
    .option('--disabled', 'disable credential');
  credentialAdd.action((serverId: string, options: CredentialAddOptions) =>
    runApiAction(runtime, credentialAdd, async (client) => {
      client.requireProjectId();
      const authMethod = options.authMethod ?? 'authorization_bearer';
      if (authMethod !== 'authorization_bearer' && authMethod !== 'x_api_key') {
        throw new CliCommandInputError(
          'mcp.invalid_auth_method',
          '--auth-method must be authorization_bearer or x_api_key.',
        );
      }
      const input: CreateMcpServerCredentialInput = {
        label: options.label,
        secret: await resolveSecretInput({
          inline: options.secret,
          fromStdin: options.secretStdin,
          readStdin: runtime.readStdin,
          label: '--secret',
          codePrefix: 'mcp',
        }),
        authMethod,
        enabled: options.disabled !== true,
      };
      const result = await client.mcp.createMcpServerCredential(serverId, input);
      emit(result, () => humanCredential(result.credential));
    }),
  );

  const credentialTest = credentials
    .command('test <server-id> <credential-id>')
    .description('Isolation-test a credential against the upstream without promoting it.');
  credentialTest.action((serverId: string, credentialId: string) =>
    runApiAction(runtime, credentialTest, async (client) => {
      client.requireProjectId();
      const result = await client.mcp.testMcpServerCredential(serverId, credentialId);
      emit(
        result,
        () =>
          `Credential ${credentialId}: ${result.ok ? 'passes isolation' : humanDiscoveryClassification(result.classification)}${
            result.message ? ` (${result.message})` : ''
          }`,
      );
    }),
  );

  const credentialPromote = credentials
    .command('promote <server-id> <credential-id>')
    .description('Atomically cut over an isolation-verified credential as the primary.');
  credentialPromote.action((serverId: string, credentialId: string) =>
    runApiAction(runtime, credentialPromote, async (client) => {
      client.requireProjectId();
      const result = await client.mcp.promoteMcpServerCredential(serverId, credentialId);
      emit(result, () => `Credential ${credentialId} is now primary.`);
    }),
  );

  const credentialPause = credentials
    .command('pause <server-id> <credential-id>')
    .description('Pause a credential without revoking it.');
  credentialPause.action((serverId: string, credentialId: string) =>
    runApiAction(runtime, credentialPause, async (client) => {
      client.requireProjectId();
      await client.mcp.pauseMcpServerCredential(serverId, credentialId);
      emit(
        { id: credentialId, serverId, paused: true },
        () => `Credential ${credentialId} paused.`,
      );
    }),
  );

  const credentialResume = credentials
    .command('resume <server-id> <credential-id>')
    .description('Resume a previously paused credential.');
  credentialResume.action((serverId: string, credentialId: string) =>
    runApiAction(runtime, credentialResume, async (client) => {
      client.requireProjectId();
      await client.mcp.resumeMcpServerCredential(serverId, credentialId);
      emit(
        { id: credentialId, serverId, resumed: true },
        () => `Credential ${credentialId} resumed.`,
      );
    }),
  );

  const credentialDelete = credentials
    .command('delete <server-id> <credential-id>')
    .description('Revoke an upstream credential.');
  credentialDelete.action((serverId: string, credentialId: string) =>
    runApiAction(runtime, credentialDelete, async (client) => {
      client.requireProjectId();
      await client.mcp.deleteMcpServerCredential(serverId, credentialId);
      const data = { id: credentialId, serverId, deleted: true };
      emit(data, () => `Revoked credential ${credentialId} from server ${serverId}.`);
    }),
  );

  // --- OpenAPI import ------------------------------------------------------
  const openapi = mcp.command('openapi').description('Import an OpenAPI spec as MCP tools.');
  const openapiImport = openapi
    .command('import [display-name]')
    .description('Create an MCP and draft tools from an OpenAPI JSON or YAML spec.')
    .option('--spec-file <path>', 'path to a local OpenAPI JSON or YAML file')
    .option('--url <url>', 'public URL of an OpenAPI JSON or YAML file');
  openapiImport.action(
    (displayName: string | undefined, options: { specFile?: string; url?: string }) =>
      runApiAction(runtime, openapiImport, async (client) => {
        client.requireProjectId();
        if ((options.specFile ? 1 : 0) + (options.url ? 1 : 0) !== 1) {
          throw new CliCommandInputError(
            'mcp.openapi_source_required',
            'Provide exactly one of --spec-file <path> or --url <url>.',
          );
        }
        const input: ImportOpenApiInput = {
          ...(displayName ? { displayName } : {}),
          ...(options.specFile
            ? { specText: await readFile(options.specFile, 'utf8') }
            : { specUrl: options.url }),
        };
        const result = await client.mcp.importMcpOpenApi(input);
        emit(result, () => {
          const toolNames = result.tools.map((tool) => tool.normalizedToolName).join(', ');
          return `Imported server ${result.server.id} with ${result.tools.length} tool(s): ${toolNames}`;
        });
      }),
  );

  // --- Tools ---------------------------------------------------------------
  const tools = mcp.command('tools').description('Manage the published tool catalog.');

  const toolsList = tools
    .command('list <server-id>')
    .description('List tools cataloged for a server.');
  toolsList.action((serverId: string) =>
    runApiAction(runtime, toolsList, async (client) => {
      client.requireProjectId();
      const result = await client.mcp.listMcpServerTools(serverId);
      emit(result, () => humanTools(result.tools));
    }),
  );

  const setPublishState = tools
    .command('set-publish-state <server-id> <tool-id>')
    .description("Set a tool's discovery publish state.")
    .requiredOption('--state <state>', `publish state: ${PUBLISH_STATES.join(' | ')}`);
  setPublishState.action((serverId: string, toolId: string, options: { state: McpPublishState }) =>
    runApiAction(runtime, setPublishState, async (client) => {
      client.requireProjectId();
      const publishState = parseEnum(options.state, PUBLISH_STATES, '--state');
      const result = await client.mcp.updateMcpToolPublishState(serverId, toolId, publishState);
      emit(
        result,
        () => `Tool ${result.tool.id} publish state is now ${result.tool.publishState}.`,
      );
    }),
  );

  // --- Policies ------------------------------------------------------------
  const policies = mcp.command('policies').description('Manage MCP access policies.');

  const policiesList = policies.command('list').description('List project access policies.');
  policiesList.action(() =>
    runApiAction(runtime, policiesList, async (client) => {
      client.requireProjectId();
      const result = await client.mcp.listMcpPolicies();
      emit(result, () => humanPolicies(result.policies));
    }),
  );

  const policyCreate = policies
    .command('create')
    .description('Create an allow/deny access policy.')
    .requiredOption('--effect <effect>', `policy effect: ${EFFECTS.join(' | ')}`)
    .requiredOption('--principal-kind <kind>', `principal kind: ${PRINCIPAL_KINDS.join(' | ')}`)
    .requiredOption('--principal-ref <ref>', 'principal reference (role name or id)')
    .option(
      '--action <action>',
      `action: ${ACTIONS.join(' | ')} (repeatable, at least one)`,
      collect,
    )
    .option('--server <id>', 'server id to scope to (repeatable; omit = all)', collect)
    .option('--tool <name>', 'tool name to scope to (repeatable; omit = all)', collect)
    .option('--priority <n>', 'evaluation priority (higher wins ordering)', (value) =>
      Number.parseInt(value, 10),
    )
    .action((options: PolicyCreateOptions) =>
      runApiAction(runtime, policyCreate, async (client) => {
        client.requireProjectId();
        const effect = parseEnum(options.effect, EFFECTS, '--effect');
        const principalKind = parseEnum(options.principalKind, PRINCIPAL_KINDS, '--principal-kind');
        const actions = (options.action ?? []).map((raw) => parseEnum(raw, ACTIONS, '--action'));
        if (actions.length === 0) {
          throw new CliCommandInputError(
            'mcp.policy_no_actions',
            'Provide at least one --action (read, invoke).',
          );
        }
        const input: CreateMcpPolicyPayload = {
          effect,
          priority: Number.isInteger(options.priority) ? options.priority : 100,
          principalKind,
          principalRef: options.principalRef,
          serverIds: options.server && options.server.length > 0 ? options.server : null,
          toolNames: options.tool && options.tool.length > 0 ? options.tool : null,
          actions,
        };
        const result = await client.mcp.createMcpPolicy(input);
        emit(result, () => humanPolicy(result.policy));
      }),
    );

  const policyDelete = policies
    .command('delete <policy-id>')
    .description('Delete an access policy.');
  policyDelete.action((policyId: string) =>
    runApiAction(runtime, policyDelete, async (client) => {
      client.requireProjectId();
      await client.mcp.deleteMcpPolicy(policyId);
      const data = { id: policyId, deleted: true };
      emit(data, () => `Deleted policy ${policyId}.`);
    }),
  );

  program.addCommand(mcp);
}

async function buildCreateServerInput(
  displayName: string,
  options: ServerCreateOptions,
): Promise<CreateMcpServerInput> {
  const sourceKind = parseEnum(options.source, SOURCE_KINDS, '--source');

  let openapiSpec: Record<string, unknown> | null = null;
  if (sourceKind === 'openapi') {
    if (!options.specFile) {
      throw new CliCommandInputError(
        'mcp.spec_file_required',
        '--spec-file is required when --source openapi.',
      );
    }
    openapiSpec = await readJsonObject(options.specFile);
  }

  if (!options.url && sourceKind !== 'openapi') {
    throw new CliCommandInputError('mcp.url_required', '--url is required for MCP servers.');
  }

  return {
    displayName,
    sourceKind,
    baseUrl: options.url ?? null,
    openapiSpec,
    enabled: options.disabled !== true,
  };
}

async function buildUpdateServerInput(options: ServerUpdateOptions): Promise<UpdateMcpServerInput> {
  const input: UpdateMcpServerInput = {};
  if (options.name !== undefined) input.displayName = options.name;
  if (options.url !== undefined) input.baseUrl = options.url === '' ? null : options.url;
  if (options.specFile !== undefined) input.openapiSpec = await readJsonObject(options.specFile);
  if (options.enabled) input.enabled = true;
  if (options.disabled) input.enabled = false;
  if (
    input.displayName === undefined &&
    input.baseUrl === undefined &&
    input.openapiSpec === undefined &&
    input.enabled === undefined
  ) {
    throw new CliCommandInputError(
      'mcp.server_no_update',
      'Provide at least one of --name, --url, --spec-file, --enabled, or --disabled.',
    );
  }
  return input;
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  const text = await readFile(path, 'utf8');
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to input error
  }
  throw new CliCommandInputError('mcp.invalid_spec_file', 'Spec file must be a JSON object.');
}

// --- Human rendering -------------------------------------------------------

function humanConnectionStatus(status: McpServerRecord['connectionStatus']): string {
  switch (status) {
    case 'reachable':
      return 'connected';
    case 'unreachable':
      return 'connection_failed';
    case 'disabled':
      return 'disabled';
    case 'unknown':
    default:
      return 'not_probed';
  }
}

function humanDiscoveryClassification(classification: string): string {
  switch (classification) {
    case 'unauthorized':
      return 'invalid credential (401)';
    case 'forbidden':
      return 'permission denied (403)';
    case 'network_error':
      return 'upstream unreachable';
    case 'unsupported':
      return 'no safe probe path';
    case 'ok':
      return 'reachable';
    default:
      return classification;
  }
}

function humanMcpSettings(settings: McpGatewaySettings): string {
  return `MCP tool gateway: ${settings.enabled ? 'enabled' : 'paused'}.`;
}

function humanServers(rows: McpServerRecord[]): string {
  if (rows.length === 0) return 'No MCP servers registered.';
  const header = 'ID                                  NAME                 CONNECTION   ENABLED';
  const lines = rows.map((row) =>
    [
      row.id.padEnd(36),
      row.displayName.padEnd(20).slice(0, 20),
      humanConnectionStatus(row.connectionStatus).padEnd(11),
      row.enabled ? 'yes' : 'no',
    ].join(' '),
  );
  return [header, ...lines].join('\n');
}

function humanServer(server: McpServerRecord): string {
  return `Server ${server.id} (${server.displayName}) — ${humanConnectionStatus(server.connectionStatus)}, ${server.enabled ? 'enabled' : 'disabled'}.`;
}

function humanTestResult(serverId: string, result: McpConnectionTestResult): string {
  return `Server ${serverId}: ${result.ok ? 'OK' : 'UNREACHABLE'} — ${humanConnectionStatus(result.connectionStatus)}${
    result.message ? ` (${result.message})` : ''
  }${result.toolCount !== null ? `, ${result.toolCount} tool(s) discovered` : ''}.`;
}

function humanSyncResult(serverId: string, result: SyncMcpCatalogResult): string {
  return `Server ${serverId}: catalog v${result.catalogVersion} now exposes ${result.tools.length} tool(s); archived ${result.archivedTools.length}.`;
}

function humanCredentials(rows: McpServerCredentialRecord[]): string {
  if (rows.length === 0) return 'No upstream credentials.';
  const header = 'ID                                  LABEL               ROLE      ENABLED';
  const lines = rows.map((row) =>
    [
      row.id.padEnd(36),
      row.label.padEnd(19).slice(0, 19),
      row.role.padEnd(9),
      row.enabled ? 'yes' : 'no',
    ].join(' '),
  );
  return [header, ...lines].join('\n');
}

function humanCredential(credential: McpServerCredentialRecord): string {
  return `Credential ${credential.id} (${credential.label}) — ${credential.role}, ${credential.enabled ? 'enabled' : 'paused'}.`;
}

function humanTools(rows: McpToolRecord[]): string {
  if (rows.length === 0) return 'No tools cataloged.';
  const header = 'ID                                  NAME                 STATE';
  const lines = rows.map((row) =>
    [row.id.padEnd(36), row.normalizedToolName.padEnd(20).slice(0, 20), row.publishState].join(' '),
  );
  return [header, ...lines].join('\n');
}

function humanPolicies(rows: McpAccessPolicy[]): string {
  if (rows.length === 0) return 'No access policies.';
  const header =
    'ID                                  EFFECT  PRIORITY  PRINCIPAL                          ACTIONS';
  const lines = rows.map((row) =>
    [
      row.id.padEnd(36),
      row.effect.padEnd(7),
      String(row.priority).padEnd(8),
      `${row.principal.kind}:${row.principal.ref}`.padEnd(34).slice(0, 34),
      row.actions.join(','),
    ].join(' '),
  );
  return [header, ...lines].join('\n');
}

function humanPolicy(policy: McpAccessPolicy): string {
  return `Policy ${policy.id}: ${policy.effect} ${policy.actions.join(',')} for ${policy.principal.kind}:${policy.principal.ref} (priority ${policy.priority}).`;
}
