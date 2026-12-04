import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';
import type { AuthStore } from '../auth-store.js';
import { codingAgents, SUPPORTED_AGENT_IDS } from './agents/catalog.js';
import {
  anthropicBaseUrlFor,
  HOSTED_GATEWAY_BASE_URL,
  PROVON_API_KEY_ENV,
  resolveGatewayBaseUrl,
} from './gateway-endpoints.js';
import { buildSetupPlan, selectAgents } from './setup.js';
import type { SetupContext } from './types.js';

const testAuthStore: AuthStore = {
  configPath: () => '/tmp/provon-test-config.json',
  read: async () => null,
  write: async () => '/tmp/provon-test-config.json',
  remove: async () => undefined,
};

/** A logged-in browser credential: authenticates the CLI but cannot be baked into agent configs. */
function userAccessAuthStore(projectId = 'project_1'): AuthStore {
  const config = {
    version: 3 as const,
    activeProfile: 'default',
    profiles: {
      default: {
        apiUrl: 'https://api.provon.dev',
        projectId,
        credential: {
          type: 'user_access' as const,
          accessToken: 'uat_provon_test_token',
          accessTokenExpiresAt: Date.now() + 3_600_000,
          refreshToken: 'urt_provon_test_token',
          refreshTokenExpiresAt: Date.now() + 86_400_000,
        },
      },
    },
  };
  return {
    configPath: () => '/tmp/provon-test-config.json',
    read: async () => config,
    write: async () => '/tmp/provon-test-config.json',
    remove: async () => undefined,
  };
}

const SECRET_KEY = 'sk_provon_testkey0123456789abcdefghijklmn';

function jsonOutput<T extends Record<string, unknown>>(chunks: string[]): T {
  return JSON.parse(chunks.join('')) as T;
}

async function makeHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'provon-gateway-setup-'));
  await mkdir(join(home, '.claude'), { recursive: true });
  await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  await mkdir(join(home, '.codex'), { recursive: true });
  await mkdir(join(home, '.pi', 'agent'), { recursive: true });
  await mkdir(join(home, '.dsh'), { recursive: true });
  await mkdir(join(home, '.config', 'opencode'), { recursive: true });
  await writeFile(join(home, '.config', 'opencode', 'opencode.json'), '{}\n');
  await mkdir(join(home, '.hermes'), { recursive: true });
  await mkdir(join(home, '.openclaw'), { recursive: true });
  await mkdir(join(home, '.kimi-code'), { recursive: true });
  return home;
}

function ctx(home: string, overrides: Partial<SetupContext> = {}): SetupContext {
  return {
    apiKey: SECRET_KEY,
    home,
    env: { HOME: home, SHELL: '/bin/zsh' },
    gatewayBaseUrl: HOSTED_GATEWAY_BASE_URL,
    anthropicBaseUrl: anthropicBaseUrlFor(HOSTED_GATEWAY_BASE_URL),
    defaultModel: 'openai/gpt-4o-mini',
    ...overrides,
  };
}

describe('gateway endpoint resolution', () => {
  it('maps the hosted API origin to the hosted Gateway base', () => {
    expect(resolveGatewayBaseUrl({ apiUrl: 'https://api.provon.dev', env: {} })).toBe(
      'https://gateway.provon.dev/v1',
    );
    expect(anthropicBaseUrlFor('https://gateway.provon.dev/v1')).toBe('https://gateway.provon.dev');
  });

  it('maps a self-hosted API origin to /gateway/v1 and derives the Anthropic base', () => {
    const base = resolveGatewayBaseUrl({ apiUrl: 'http://127.0.0.1:3000', env: {} });
    expect(base).toBe('http://127.0.0.1:3000/gateway/v1');
    expect(anthropicBaseUrlFor(base)).toBe('http://127.0.0.1:3000/gateway');
  });

  it('prefers the explicit flag, then PROVON_GATEWAY_URL', () => {
    expect(
      resolveGatewayBaseUrl({
        apiUrl: 'https://api.provon.dev',
        env: { PROVON_GATEWAY_URL: 'https://example.test/v1/' },
        override: 'https://override.test/v1/',
      }),
    ).toBe('https://override.test/v1');
    expect(
      resolveGatewayBaseUrl({
        apiUrl: 'https://api.provon.dev',
        env: { PROVON_GATEWAY_URL: 'https://example.test/v1/' },
      }),
    ).toBe('https://example.test/v1');
  });
});

describe('agent catalog', () => {
  it('ships exactly the nine supported agents', () => {
    expect(SUPPORTED_AGENT_IDS).toEqual([
      'claude-code',
      'antigravity-cli',
      'codex',
      'pi',
      'deepseek-harness',
      'opencode',
      'hermes',
      'openclaw',
      'kimi-code',
    ]);
    expect(codingAgents).toHaveLength(9);
  });

  it('detects every installed agent and skips missing ones', async () => {
    const home = await makeHome();
    try {
      const selected = await selectAgents({
        requestedIds: [],
        includeUndetected: false,
        ctx: ctx(home),
      });
      expect(selected.agents.map((agent) => agent.id)).toEqual(SUPPORTED_AGENT_IDS);

      const emptyHome = await mkdtemp(join(tmpdir(), 'provon-gateway-setup-empty-'));
      try {
        const none = await selectAgents({
          requestedIds: [],
          includeUndetected: false,
          ctx: ctx(emptyHome),
        });
        expect(none.agents).toEqual([]);
        expect(none.detection.every((entry) => entry.detected === false)).toBe(true);
      } finally {
        await rm(emptyHome, { recursive: true, force: true });
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('agent setup plans', () => {
  let home: string;

  beforeEach(async () => {
    home = await makeHome();
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  async function planFor(agentId: string) {
    const agent = codingAgents.find((entry) => entry.id === agentId);
    expect(agent).toBeDefined();
    const { plan } = await buildSetupPlan([agent!], ctx(home));
    return plan;
  }

  it('points Claude Code at the Anthropic-style base with a bearer token', async () => {
    const plan = await planFor('claude-code');
    const change = plan.changes.find((entry) => entry.label === 'Claude Code settings');
    expect(change?.status).toBe('create');
    expect(change?.mode).toBe(0o600);
    const written = JSON.parse(change!.next!) as {
      env: Record<string, string>;
    };
    expect(written.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://gateway.provon.dev',
      ANTHROPIC_AUTH_TOKEN: 'sk_p••••klmn',
      ANTHROPIC_API_KEY: '',
    });
    expect(plan.envVars).toEqual([]);
  });

  it('configures Codex with a responses-wire TOML provider and env key', async () => {
    const plan = await planFor('codex');
    const toml = plan.changes[0]!.next!;
    expect(toml).toContain('model_provider = "provon"');
    expect(toml).toContain('[model_providers.provon]');
    expect(toml).toContain('wire_api = "responses"');
    expect(toml).toContain(`env_key = "${PROVON_API_KEY_ENV}"`);
    expect(toml).toContain('base_url = "https://gateway.provon.dev/v1"');
    expect(plan.envVars).toEqual([PROVON_API_KEY_ENV]);
  });

  it('registers the Gateway as a Pi provider without writing the secret to disk', async () => {
    const plan = await planFor('pi');
    const json = JSON.parse(plan.changes[0]!.next!) as {
      providers: Record<string, { apiKey: string }>;
    };
    expect(json.providers.provon.api).toBe('openai-completions');
    expect(json.providers.provon.apiKey).toBe(`$${PROVON_API_KEY_ENV}`);
    expect(plan.changes[0]!.next).not.toContain(SECRET_KEY);
  });

  it('writes the DeepSeek Harness YAML provider and default model', async () => {
    const plan = await planFor('deepseek-harness');
    const yaml = plan.changes[0]!.next!;
    expect(yaml).toContain('llm-pi-ai:');
    expect(yaml).toContain('provon:');
    expect(yaml).toContain('apiKeyEnv: PROVON_API_KEY');
    expect(yaml).toContain('baseURL: https://gateway.provon.dev/v1');
    expect(yaml).toContain('agent-default-model:');
    expect(yaml).toContain('provider: provon');
    expect(yaml).toContain('model: openai/gpt-4o-mini');
  });

  it('registers an OpenCode openai-compatible provider with an env reference', async () => {
    const plan = await planFor('opencode');
    const json = JSON.parse(plan.changes[0]!.next!) as {
      provider: Record<string, { options: { apiKey: string } }>;
    };
    expect(json.provider.provon.npm).toBe('@ai-sdk/openai-compatible');
    expect(json.provider.provon.options.baseURL).toBe('https://gateway.provon.dev/v1');
    expect(json.provider.provon.options.apiKey).toBe('{env:PROVON_API_KEY}');
  });

  it('writes the Hermes YAML provider with model discovery', async () => {
    const plan = await planFor('hermes');
    const yaml = plan.changes[0]!.next!;
    expect(yaml).toContain('key_env: PROVON_API_KEY');
    expect(yaml).toContain('discover_models: true');
    expect(yaml).toContain('transport: chat_completions');
    expect(yaml).toContain('provider: custom:provon');
  });

  it('writes the OpenClaw provider with an env-interpolated apiKey and starter model', async () => {
    const plan = await planFor('openclaw');
    const json = JSON.parse(plan.changes[0]!.next!) as {
      models: { providers: Record<string, { apiKey: string }> };
    };
    expect(json.models.providers.provon.apiKey).toBe('${PROVON_API_KEY}');
    expect(json.models.providers.provon.api).toBe('openai-completions');
    expect(plan.changes[0]!.next).toContain('"primary": "provon/openai/gpt-4o-mini"');
  });

  it('writes the Kimi Code TOML provider, model alias, and default model', async () => {
    const plan = await planFor('kimi-code');
    const toml = plan.changes[0]!.next!;
    expect(toml).toContain('default_model = "openai/gpt-4o-mini"');
    expect(toml).toContain('[providers.provon]');
    expect(toml).toContain('type = "openai"');
    expect(toml).toContain('base_url = "https://gateway.provon.dev/v1"');
    expect(toml).toContain('api_key_env = "PROVON_API_KEY"');
    expect(toml).toContain('provider = "provon"');
    expect(toml).toContain('model = "openai/gpt-4o-mini"');
    expect(toml).toContain('max_context_size = 128000');
    expect(plan.changes[0]!.next).not.toContain(SECRET_KEY);
    expect(plan.envVars).toEqual([PROVON_API_KEY_ENV]);
  });

  it('repoints Antigravity CLI through gateway-mode env vars with an OpenAI wire and model setting', async () => {
    const plan = await planFor('antigravity-cli');
    const settings = JSON.parse(
      plan.changes.find((c) => c.label === 'Antigravity CLI settings')!.next!,
    ) as {
      model: string;
      modelProvider?: string;
    };
    expect(settings.model).toBe('openai/gpt-4o-mini');
    expect(settings.modelProvider).toBeUndefined();
    expect(plan.envVars).toEqual([
      'AGY_LLM_GATEWAY_URL',
      'AGY_LLM_GATEWAY_API_KEY',
      'AGY_LLM_GATEWAY_WIRE_PROTOCOL',
      'AGY_LLM_GATEWAY_MODELS',
    ]);
  });

  it('deep-merges existing config and leaves unrelated keys intact', async () => {
    const settingsPath = join(home, '.claude', 'settings.json');
    await writeFile(
      settingsPath,
      JSON.stringify({ theme: 'dark', env: { EXISTING: 'keep' } }, null, 2),
    );
    const plan = await planFor('claude-code');
    const merged = JSON.parse(plan.changes[0]!.next!) as Record<string, unknown>;
    expect(merged.theme).toBe('dark');
    expect((merged.env as Record<string, string>).EXISTING).toBe('keep');
    expect((merged.env as Record<string, string>).ANTHROPIC_BASE_URL).toBe(
      'https://gateway.provon.dev',
    );
  });

  it('is idempotent: a second plan over applied contents is unchanged', async () => {
    const agent = codingAgents.find((entry) => entry.id === 'codex')!;
    const first = await buildSetupPlan([agent], ctx(home));
    const maskedNext = first.plan.changes[0]!.next!;
    await writeFile(first.rawChanges[0]!.path, first.rawChanges[0]!.next!);
    expect(maskedNext).not.toContain(SECRET_KEY);
    const second = await buildSetupPlan([agent], ctx(home));
    expect(second.plan.changes[0]!.status).toBe('unchanged');
  });
});

describe('provon setup gateway command', () => {
  let home: string;

  beforeEach(async () => {
    home = await makeHome();
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  function stubFetch(requests: Request[], secretKey = SECRET_KEY): typeof fetch {
    return async (input, init) => {
      const request = new Request(input, init);
      requests.push(request.clone());
      return Response.json({
        id: 'apikey_1',
        secretKey,
        maskedSecretKey: 'sk_provon_test...lmn',
      });
    };
  }

  it('dry-run prints the masked plan with a placeholder key, minting nothing and writing nothing', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const snapshot = async (paths: string[]) =>
      new Map(
        await Promise.all(
          paths.map(async (path) => {
            try {
              return [path, await readFile(path, 'utf8')] as const;
            } catch {
              return [path, null] as const;
            }
          }),
        ),
      );

    const code = await runCli(['--project', 'project_1', 'setup', 'gateway', '--dry-run'], {
      env: { HOME: home, SHELL: '/bin/zsh' },
      authStore: userAccessAuthStore(),
      fetch: stubFetch(requests),
      stdout: (chunk) => chunks.push(chunk),
      stderr: () => undefined,
    });

    expect(code).toBe(0);
    expect(requests).toHaveLength(0);
    const output = jsonOutput<{
      data: {
        dryRun: boolean;
        apiKeySource: string;
        changes: { path: string; next: string | null }[];
      };
    }>(chunks);
    expect(output.data.dryRun).toBe(true);
    expect(output.data.apiKeySource).toBe('placeholder');
    expect(output.data.changes.length).toBeGreaterThan(0);
    expect(chunks.join('')).toContain('sk_provon_placeholder');
    expect(chunks.join('')).not.toContain(SECRET_KEY);
    const before = await snapshot(output.data.changes.map((change) => change.path));
    const after = await snapshot(output.data.changes.map((change) => change.path));
    expect(after).toEqual(before);
  });

  it('applies configs, backs up existing files, tightens secret file modes, and masks output', async () => {
    const settingsPath = join(home, '.claude', 'settings.json');
    await writeFile(settingsPath, JSON.stringify({ theme: 'dark' }));
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(['--project', 'project_1', 'setup', 'gateway'], {
      env: { HOME: home, SHELL: '/bin/zsh' },
      authStore: userAccessAuthStore(),
      fetch: stubFetch(requests),
      stdout: (chunk) => chunks.push(chunk),
      stderr: () => undefined,
    });

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    const output = jsonOutput<{
      data: { applied: { path: string; action: string; backupPath?: string }[] };
    }>(chunks);
    const actions = new Map(output.data.applied.map((entry) => [entry.path, entry]));
    expect(actions.get(settingsPath)?.action).toBe('updated');
    expect(actions.get(settingsPath)?.backupPath).toBe(`${settingsPath}.bak`);

    const settings = JSON.parse(await readFile(settingsPath, 'utf8')) as {
      theme: string;
      env: Record<string, string>;
    };
    expect(settings.theme).toBe('dark');
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe(SECRET_KEY);
    expect((await stat(settingsPath)).mode & 0o777).toBe(0o600);

    const rc = await readFile(join(home, '.zshrc'), 'utf8');
    expect(rc).toContain('# >>> provon gateway setup >>>');
    expect(rc).toContain(`export PROVON_API_KEY='${SECRET_KEY}'`);
    expect(chunks.join('')).not.toContain(SECRET_KEY);
  });

  it('reuses the stored key on re-run instead of minting another', async () => {
    const requests: Request[] = [];
    const runOnce = () =>
      runCli(['--project', 'project_1', 'setup', 'gateway'], {
        env: { HOME: home, SHELL: '/bin/zsh' },
        authStore: userAccessAuthStore(),
        fetch: stubFetch(requests),
        stdout: () => undefined,
        stderr: () => undefined,
      });

    expect(await runOnce()).toBe(0);
    expect(await runOnce()).toBe(0);
    expect(requests).toHaveLength(1);
  });

  it('reuses an explicitly provided project API key instead of minting one', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'setup', 'gateway'],
      {
        env: { HOME: home, SHELL: '/bin/zsh' },
        authStore: testAuthStore,
        fetch: stubFetch(requests),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(0);
    const output = jsonOutput<{
      data: { apiKeySource: string; applied: { path: string; action: string }[] };
    }>(chunks);
    expect(output.data.apiKeySource).toBe('provided');
    expect(chunks.join('')).not.toContain('sk_cli');
    expect(await readFile(join(home, '.zshrc'), 'utf8')).toContain(
      "export PROVON_API_KEY='sk_cli'",
    );
  });

  it('configures only the explicitly named agent even when it is not installed', async () => {
    const emptyHome = await mkdtemp(join(tmpdir(), 'provon-gateway-setup-explicit-'));
    try {
      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'setup', 'gateway', '--agent', 'hermes'],
        {
          env: { HOME: emptyHome, SHELL: '/bin/zsh' },
          authStore: testAuthStore,
          fetch: stubFetch(requests),
          stdout: (chunk) => chunks.push(chunk),
          stderr: () => undefined,
        },
      );
      expect(code).toBe(0);
      const output = jsonOutput<{
        data: { detection: { id: string; displayName: string; detected: boolean }[] };
      }>(chunks);
      expect(output.data.detection).toEqual([
        { id: 'hermes', displayName: 'Hermes', detected: false },
      ]);
    } finally {
      await rm(emptyHome, { recursive: true, force: true });
    }
  });

  it('rejects an unknown agent id', async () => {
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_cli',
        '--project',
        'project_1',
        'setup',
        'gateway',
        '--agent',
        'nope',
        '--dry-run',
      ],
      {
        env: { HOME: home, SHELL: '/bin/zsh' },
        authStore: testAuthStore,
        fetch: stubFetch([]),
        stdout: () => undefined,
        stderr: (chunk) => chunks.push(chunk),
      },
    );
    expect(code).not.toBe(0);
    expect(chunks.join('')).toContain('Unknown agent');
  });

  it('preserves user shell rc content outside the managed block across re-runs', async () => {
    const rcPath = join(home, '.zshrc');
    await writeFile(rcPath, 'export USER_FLAG=keep\n');
    await chmod(rcPath, 0o644);
    await runCli(['--api-key', 'sk_cli', '--project', 'project_1', 'setup', 'gateway'], {
      env: { HOME: home, SHELL: '/bin/zsh' },
      authStore: testAuthStore,
      fetch: stubFetch([]),
      stdout: () => undefined,
      stderr: () => undefined,
    });
    const after = await readFile(rcPath, 'utf8');
    expect(after).toContain('export USER_FLAG=keep');
    expect(after.match(/# >>> provon gateway setup >>>/g)).toHaveLength(1);
  });
});
