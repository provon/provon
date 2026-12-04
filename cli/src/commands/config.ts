import { Command } from 'commander';
import {
  DEFAULT_API_URL,
  defaultOtelUrlForApiUrl,
  readAuthProfile,
  updateAuthProfile,
  type AuthProfile,
} from '../auth-store.js';
import { CliCommandInputError } from '../cli-errors.js';
import { type CliRuntime, type GlobalOptions } from '../cli-runtime.js';
import { configureCommandIo, runCommandAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

interface ConfigOptions {
  profile?: string;
}

const CONFIG_SETTINGS = {
  'api-url': {
    read: (profile: AuthProfile | null): string => profile?.apiUrl ?? DEFAULT_API_URL,
    update: (value: string): Partial<AuthProfile> => ({ apiUrl: normalizeApiUrl(value) }),
  },
  'otel-url': {
    read: effectiveOtelUrl,
    update: (value: string): Partial<AuthProfile> => ({ otelUrl: normalizeOtelUrl(value) }),
  },
} satisfies Record<
  string,
  {
    read: (profile: AuthProfile | null) => string | null;
    update: (value: string) => Partial<AuthProfile>;
  }
>;

type ConfigSetting = keyof typeof CONFIG_SETTINGS;

const SUPPORTED_CONFIG_SETTINGS = Object.keys(CONFIG_SETTINGS) as ConfigSetting[];

export function registerConfigCommands(program: Command, runtime: CliRuntime): void {
  const config = new Command('config').description('Manage local Provon CLI settings.');
  configureCommandIo(config, runtime);
  config.addHelpText(
    'after',
    `\nSupported settings:\n${SUPPORTED_CONFIG_SETTINGS.map((setting) => `  ${setting}`).join('\n')}\n`,
  );

  const get = config
    .command('get')
    .description('Show one setting or all local CLI settings.')
    .argument('[key]', 'setting name');
  get.option('--profile <name>', 'profile name');
  get.action((key: string | undefined, options: ConfigOptions) =>
    runCommandAction(runtime, async () => {
      const global = get.optsWithGlobals<GlobalOptions>();
      const authProfile = await readAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profile: options.profile ?? global.profile,
      });
      const name = authProfile.profileName;
      if (key !== undefined) {
        const setting = parseConfigSetting(key);
        writeSuccess(runtime, {
          profile: name,
          configPath: runtime.authStore.configPath(runtime.env),
          key: setting,
          value: CONFIG_SETTINGS[setting].read(authProfile.profile),
        });
        return;
      }
      writeSuccess(runtime, {
        profile: name,
        configPath: runtime.authStore.configPath(runtime.env),
        apiUrl: authProfile.profile?.apiUrl ?? DEFAULT_API_URL,
        otelUrl: effectiveOtelUrl(authProfile.profile),
      });
    }),
  );

  const set = config
    .command('set')
    .description('Set a supported local CLI setting.')
    .argument('<key>', 'setting name')
    .argument('<value>', 'setting value')
    .option('--profile <name>', 'profile name');
  set.action((key: string, value: string, options: ConfigOptions) =>
    runCommandAction(runtime, async () => {
      const setting = parseConfigSetting(key);
      const update = CONFIG_SETTINGS[setting].update(value);
      const global = set.optsWithGlobals<GlobalOptions>();
      const existing = await readAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profile: options.profile ?? global.profile,
      });
      const name = existing.profileName;
      const result = await updateAuthProfile({
        store: runtime.authStore,
        env: runtime.env,
        profileName: name,
        update,
      });
      writeSuccess(runtime, {
        profile: name,
        configPath: result.configPath,
        key: setting,
        value: CONFIG_SETTINGS[setting].read(result.profile),
      });
    }),
  );

  program.addCommand(config);
}

function parseConfigSetting(value: string): ConfigSetting {
  if (Object.hasOwn(CONFIG_SETTINGS, value)) {
    return value as ConfigSetting;
  }
  throw new CliCommandInputError(
    'config.unsupported_setting',
    `Unsupported setting "${value}". Supported settings: ${SUPPORTED_CONFIG_SETTINGS.join(', ')}.`,
    {
      exitCode: 6,
      details: { setting: value, supportedSettings: SUPPORTED_CONFIG_SETTINGS },
    },
  );
}

function effectiveOtelUrl(profile: AuthProfile | null): string {
  return profile?.otelUrl ?? defaultOtelUrlForApiUrl(profile?.apiUrl ?? DEFAULT_API_URL);
}

function normalizeApiUrl(value: string): string {
  return normalizeHttpUrl(value, 'api_url', 'API URL');
}

function normalizeOtelUrl(value: string): string {
  return normalizeHttpUrl(value, 'otel_url', 'OTEL URL');
}

function normalizeHttpUrl(value: string, code: string, label: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliCommandInputError(`config.invalid_${code}`, `${label} must be a valid URL.`, {
      exitCode: 6,
    });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new CliCommandInputError(`config.invalid_${code}`, `${label} must use http or https.`, {
      exitCode: 6,
    });
  }
  return url.toString().replace(/\/+$/, '');
}
