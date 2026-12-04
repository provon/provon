import { readFile } from 'node:fs/promises';
import { Command, InvalidArgumentError } from 'commander';
import { projectConnectorKinds, type ProjectConnectorKind } from '@provon/api/connectors/types';
import { CliCommandInputError } from '../cli-errors.js';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { writeSuccess } from '../output.js';
import { resolveSecretInput } from '../secret-input.js';

interface ConnectorUpdateOptions {
  enabled?: boolean;
  disabled?: boolean;
  configFile?: string;
  secret?: string;
  secretStdin?: boolean;
}

export function registerConnectorCommands(program: Command, runtime: CliRuntime): void {
  const connectors = new Command('connectors').description(
    'Manage project connector integrations.',
  );
  configureCommandIo(connectors, runtime);

  const list = connectors.command('list').description('List project connectors.');
  list.action(() =>
    runApiAction(runtime, list, async (client) => {
      client.requireProjectId();
      writeSuccess(runtime, { connectors: await client.listProjectConnectors<unknown[]>() });
    }),
  );

  const update = connectors
    .command('update')
    .description('Configure a connector.')
    .argument('<kind>', 'connector kind', parseIntegrationKind)
    .option('--enabled', 'enable connector')
    .option('--disabled', 'disable connector')
    .option('--config-file <path>', 'path to JSON config file')
    .option('--secret <secret>', 'connector secret or token')
    .option('--secret-stdin', 'read the connector secret from stdin');
  update.action((kind: ProjectConnectorKind, options: ConnectorUpdateOptions) =>
    runApiAction(runtime, update, async (client) => {
      client.requireProjectId();
      if (options.enabled && options.disabled) {
        throw new CliCommandInputError(
          'connectors.conflicting_state',
          'Use either --enabled or --disabled, not both.',
        );
      }
      const hasSecretInput = options.secret !== undefined || options.secretStdin === true;
      const hasConfigOrSecret = Boolean(options.configFile) || hasSecretInput;
      const hasStateChange = options.enabled === true || options.disabled === true;
      if (!hasConfigOrSecret && !hasStateChange) {
        throw new CliCommandInputError(
          'connectors.missing_update',
          'Provide connector config, a secret, or an enabled state to update.',
        );
      }
      if (!hasConfigOrSecret) {
        writeSuccess(
          runtime,
          await client.setProjectConnectorEnabled<unknown>(kind, options.enabled === true),
        );
        return;
      }
      const secret = hasSecretInput
        ? await resolveSecretInput({
            inline: options.secret,
            fromStdin: options.secretStdin,
            readStdin: runtime.readStdin,
            label: '--secret',
            codePrefix: 'connectors',
          })
        : undefined;
      const config = options.configFile ? await readJsonObject(options.configFile) : undefined;
      const body: Record<string, unknown> = {};
      if (hasStateChange) body.enabled = options.enabled === true;
      if (config) body.config = config;
      if (secret !== undefined) body.secret = secret;
      writeSuccess(runtime, await client.updateProjectConnector<unknown>(kind, body));
    }),
  );

  const deleteCmd = connectors
    .command('delete')
    .description('Delete a connector.')
    .argument('<kind>', 'connector kind', parseIntegrationKind);
  deleteCmd.action((kind: ProjectConnectorKind) =>
    runApiAction(runtime, deleteCmd, async (client) => {
      client.requireProjectId();
      await client.deleteProjectConnector<unknown>(kind);
      writeSuccess(runtime, { kind, deleted: true });
    }),
  );

  program.addCommand(connectors);
}

function parseIntegrationKind(value: string): ProjectConnectorKind {
  if ((projectConnectorKinds as readonly string[]).includes(value)) {
    return value as ProjectConnectorKind;
  }
  throw new InvalidArgumentError(`expected one of: ${projectConnectorKinds.join(', ')}`);
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  const text = await readFile(path, 'utf8');
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to error
  }
  throw new CliCommandInputError('connectors.invalid_config', 'Config file must be a JSON object.');
}
