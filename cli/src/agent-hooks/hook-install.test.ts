import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../cli.js';
import type { AuthStore } from '../auth-store.js';
import * as agentDiscovery from './agent-discovery.js';

const dirs: string[] = [];
const authStore: AuthStore = {
  configPath: () => '/tmp/provon-test-config.json',
  read: async () => null,
  write: async () => '/tmp/provon-test-config.json',
  remove: async () => undefined,
};

/** A browser-login profile: has a project but no project API key hooks can bake. */
const userAccessAuthStore: AuthStore = {
  configPath: () => '/tmp/provon-test-config.json',
  read: async () => ({
    version: 3,
    activeProfile: 'default',
    profiles: {
      default: {
        apiUrl: 'https://api.provon.dev',
        projectId: 'project_1',
        credential: {
          type: 'user_access' as const,
          accessToken: 'uat_provon_test_token',
          accessTokenExpiresAt: Date.now() + 3_600_000,
          refreshToken: 'urt_provon_test_token',
          refreshTokenExpiresAt: Date.now() + 86_400_000,
        },
      },
    },
  }),
  write: async () => '/tmp/provon-test-config.json',
  remove: async () => undefined,
};

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-hook-install-'));
  dirs.push(dir);
  return dir;
}

function hooksOf(projectDir: string): Record<string, unknown> | undefined {
  const settingsPath = path.join(projectDir, '.claude', 'settings.json');
  if (!fs.existsSync(settingsPath)) return undefined;
  return (JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { hooks?: Record<string, unknown> })
    .hooks;
}

async function runHook(
  args: string[],
  home: string,
  env: Record<string, string> = {},
  project = 'project_1',
): Promise<{ code: number; output: string }> {
  const chunks: string[] = [];
  const code = await runCli(['--api-key', 'sk_test', '--project', project, 'hook', ...args], {
    env: { HOME: home, SHELL: '/bin/zsh', ...env },
    authStore,
    stdout: (chunk) => chunks.push(chunk),
    stderr: (chunk) => chunks.push(chunk),
  });
  return { code, output: chunks.join('') };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('provon hook install', () => {
  it('installs the integrated hook and removes both event sets on uninstall', async () => {
    const home = tempDir();
    const projectDir = tempDir();

    expect(
      (await runHook(['install', '--agent', 'claude-code', '--project-dir', projectDir], home))
        .code,
    ).toBe(0);
    let hooks = hooksOf(projectDir);
    expect(hooks?.PreToolUse).toBeDefined();
    expect(hooks?.PostToolUse).toBeDefined();
    expect(hooks?.Stop).toBeDefined();
    const preCommand = JSON.stringify(hooks?.PreToolUse);
    expect(preCommand).toContain('hook invoke claude preToolUse');

    expect(
      (await runHook(['uninstall', '--agent', 'claude-code', '--project-dir', projectDir], home))
        .code,
    ).toBe(0);
    hooks = hooksOf(projectDir);
    expect(hooks?.PreToolUse).toBeUndefined();
    expect(hooks?.PostToolUse).toBeUndefined();
    expect(hooks?.Stop).toBeUndefined();
  });

  it('reports the integrated hook result and Rules guidance', async () => {
    const home = tempDir();
    const projectDir = tempDir();
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_test',
        '--project',
        'project_1',
        'hook',
        'install',
        '--agent',
        'claude-code',
        '--project-dir',
        projectDir,
      ],
      {
        env: { HOME: home, SHELL: '/bin/zsh' },
        authStore,
        stdout: (chunk) => chunks.push(chunk),
        stderr: (chunk) => chunks.push(chunk),
      },
    );
    expect(code).toBe(0);
    const output = JSON.parse(chunks.join('')) as {
      data: { integration: string };
      warnings?: string[];
    };
    expect(output.data.integration).toBe('agent-hook');
    expect(JSON.stringify(output.warnings)).toContain('Rules');
  });

  it('rejects agents without hook support and points dsh to the plugin command', async () => {
    const home = tempDir();
    const unknown = await runHook(['install', '--agent', 'not-an-agent'], home);
    expect(unknown.code).toBe(6);
    expect(unknown.output).toContain('hook.install.unknown_agent');
    expect(unknown.output).not.toContain('deepseek-harness');

    const dsh = await runHook(['install', '--agent', 'deepseek-harness'], home);
    expect(dsh.code).toBe(6);
    expect(dsh.output).toContain('hook.install.dsh_uses_plugin');
    expect(dsh.output).toContain('provon plugin install dsh');
  });

  it('installs the integrated hook for an additional coding agent', async () => {
    const home = tempDir();
    const projectDir = tempDir();
    expect(
      (await runHook(['install', '--agent', 'qwen', '--project-dir', projectDir], home)).code,
    ).toBe(0);
    const settings = JSON.parse(
      fs.readFileSync(path.join(projectDir, '.qwen', 'settings.json'), 'utf8'),
    ) as { hooks?: Record<string, Array<{ hooks?: Array<{ command?: string }> }>> };
    expect(settings.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command).toContain(
      'hook invoke qwen preToolUse',
    );
    expect(settings.hooks?.PostToolUse).toBeDefined();
  });

  it('installs the integrated hook for ZCode in workspace config', async () => {
    const home = tempDir();
    const projectDir = tempDir();
    expect(
      (await runHook(['install', '--agent', 'zcode', '--project-dir', projectDir], home)).code,
    ).toBe(0);
    const config = JSON.parse(
      fs.readFileSync(path.join(projectDir, '.zcode', 'config.json'), 'utf8'),
    ) as {
      hooks?: {
        enabled?: boolean;
        events?: Record<string, Array<{ hooks?: Array<{ command?: string }> }>>;
      };
    };
    expect(config.hooks?.enabled).toBe(true);
    expect(config.hooks?.events?.PreToolUse?.[0]?.hooks?.[0]?.command).toContain(
      'hook invoke zcode preToolUse',
    );
    expect(config.hooks?.events?.PostToolUse).toBeDefined();
  });

  it('refuses to install hooks from a browser-login credential alone', async () => {
    const home = tempDir();
    const projectDir = tempDir();
    const chunks: string[] = [];
    const code = await runCli(
      ['hook', 'install', '--agent', 'claude-code', '--project-dir', projectDir],
      {
        env: { HOME: home, SHELL: '/bin/zsh' },
        authStore: userAccessAuthStore,
        stdout: (chunk) => chunks.push(chunk),
        stderr: (chunk) => chunks.push(chunk),
      },
    );

    expect(code).toBe(6);
    expect(chunks.join('')).toContain('hook.install.missing_project_api_key');
    expect(fs.existsSync(path.join(projectDir, '.claude', 'settings.json'))).toBe(false);
  });

  it('installs from PROVON_API_KEY and PROVON_PROJECT_ID when no profile exists', async () => {
    const home = tempDir();
    const projectDir = tempDir();
    const chunks: string[] = [];
    const code = await runCli(
      ['hook', 'install', '--agent', 'claude-code', '--project-dir', projectDir],
      {
        env: {
          HOME: home,
          SHELL: '/bin/zsh',
          PROVON_API_KEY: 'sk_env',
          PROVON_PROJECT_ID: 'project_env',
        },
        authStore,
        stdout: (chunk) => chunks.push(chunk),
        stderr: (chunk) => chunks.push(chunk),
      },
    );

    expect(code).toBe(0);
    expect(fs.readFileSync(path.join(projectDir, '.claude', 'settings.json'), 'utf8')).toContain(
      'sk_env',
    );
  });

  it('reports installed hook components per agent via hook status', async () => {
    const home = tempDir();
    const projectDir = tempDir();
    expect(
      (await runHook(['install', '--agent', 'claude-code', '--project-dir', projectDir], home))
        .code,
    ).toBe(0);

    const chunks: string[] = [];
    const code = await runCli(['hook', 'status', '--project-dir', projectDir], {
      env: { HOME: home, SHELL: '/bin/zsh' },
      authStore,
      stdout: (chunk) => chunks.push(chunk),
      stderr: (chunk) => chunks.push(chunk),
    });

    expect(code).toBe(0);
    const output = JSON.parse(chunks.join('')) as {
      data: {
        scope: string;
        agents: {
          agent: string;
          guard: { installed: boolean; path: string | null };
          trace: { installed: boolean; path: string | null };
        }[];
      };
    };
    expect(output.data.scope).toBe('project');
    expect(output.data.agents.find((agent) => agent.agent === 'claude-code')).toMatchObject({
      guard: { installed: true, path: path.join(projectDir, '.claude', 'settings.json') },
      trace: { installed: true, path: path.join(projectDir, '.claude', 'settings.json') },
      editions: [],
      selectedEdition: null,
    });
  });

  it('selects one compatible edition and allows unplugging its residual hooks later', async () => {
    const home = tempDir();
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    const international = path.join(home, '.qoder');
    const cn = path.join(home, '.qoder-cn');
    fs.mkdirSync(international);
    let present = true;
    const discover = agentDiscovery.createAgentDiscovery;
    vi.spyOn(agentDiscovery, 'createAgentDiscovery').mockImplementation(() =>
      discover({
        scanApplications: () => new Map(),
        locateCommand: (command) =>
          present && command.edition === 'cn' ? '/fake/qoderclicn' : null,
      }),
    );

    const install = await runHook(['install', '--agent', 'qoder'], home);
    expect(install.code).toBe(0);
    expect(JSON.parse(install.output).data.skipped).toEqual([]);
    expect(fs.existsSync(path.join(international, 'settings.json'))).toBe(false);

    present = false;
    const status = await runHook(['status'], home);
    expect(status.code).toBe(0);
    const rows = JSON.parse(status.output).data.agents as { agent: string }[];
    expect(rows.find(({ agent }) => agent === 'qoder')).toMatchObject({
      presence: 'config-only',
      connectable: false,
      selectedEdition: null,
      guard: { installed: true, path: path.join(cn, 'settings.json') },
      binding: { projectId: 'project_1' },
      editions: [
        { edition: 'international', presence: 'config-only', guard: { installed: false } },
        { edition: 'cn', presence: 'config-only', guard: { installed: true } },
      ],
    });

    const uninstall = await runHook(['uninstall', '--agent', 'qoder'], home);
    expect(uninstall.code).toBe(0);
    expect(JSON.parse(uninstall.output).data.totalRemoved).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(cn, 'settings.json'), 'utf8')).not.toContain('hook invoke');
  });

  it('does not guess between connectable or installed editions', async () => {
    const home = tempDir();
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    const international = path.join(home, '.qoder', 'settings.json');
    const cn = path.join(home, '.qoder-cn', 'settings.json');
    const discover = agentDiscovery.createAgentDiscovery;
    vi.spyOn(agentDiscovery, 'createAgentDiscovery').mockImplementation(() =>
      discover({
        scanApplications: () => new Map(),
        locateCommand: (command) => (command.edition ? '/fake/qoder' : null),
      }),
    );

    const implicit = await runHook(['install', '--agent', 'qoder'], home);
    expect(implicit.output).toContain('Multiple connectable editions');
    expect(fs.existsSync(international)).toBe(false);
    expect(fs.existsSync(cn)).toBe(false);

    for (const edition of ['international', 'cn']) {
      const pinned = await runHook(['install', '--agent', 'qoder', '--edition', edition], home);
      expect(pinned.code).toBe(0);
      expect(JSON.parse(pinned.output).data.skipped).toEqual([]);
    }
    const status = await runHook(['status'], home);
    expect(status.code).toBe(0);
    const rows = JSON.parse(status.output).data.agents as { agent: string }[];
    expect(rows.find(({ agent }) => agent === 'qoder')).toMatchObject({
      selectedEdition: null,
      guard: { installed: false, path: null },
      binding: null,
      editions: [{ guard: { installed: true } }, { guard: { installed: true } }],
    });

    const ambiguous = await runHook(['uninstall', '--agent', 'qoder'], home);
    expect(ambiguous.output).toContain('Multiple editions have Provon hooks');
    for (const file of [international, cn]) {
      expect(fs.readFileSync(file, 'utf8')).toContain('hook invoke');
    }

    const pinned = await runHook(['uninstall', '--agent', 'qoder', '--edition', 'cn'], home);
    expect(pinned.code).toBe(0);
    expect(JSON.parse(pinned.output).data.totalRemoved).toBeGreaterThan(0);
    expect(fs.readFileSync(international, 'utf8')).toContain('hook invoke');
    expect(fs.readFileSync(cn, 'utf8')).not.toContain('hook invoke');
  });

  it('will not write global hooks for an unverified agent even when explicitly named', async () => {
    const home = tempDir();
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    fs.mkdirSync(path.join(home, '.claude'));
    const discover = agentDiscovery.createAgentDiscovery;
    vi.spyOn(agentDiscovery, 'createAgentDiscovery').mockImplementation(() =>
      discover({ scanApplications: () => new Map(), locateCommand: () => null }),
    );

    const install = await runHook(['install', '--agent', 'claude-code'], home);
    expect(install.output).toContain('Only configuration was found');
    expect(hooksOf(home)).toBeUndefined();
  });

  it('keeps hook ownership and project binding separate when custom settings paths alias', async () => {
    const home = tempDir();
    const configDir = path.join(home, 'config');
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    vi.stubEnv('QODER_CONFIG_DIR', configDir);
    vi.stubEnv('QWEN_HOME', configDir);
    const discover = agentDiscovery.createAgentDiscovery;
    vi.spyOn(agentDiscovery, 'createAgentDiscovery').mockImplementation(() =>
      discover({
        scanApplications: () => new Map(),
        locateCommand: (command) => `/fake/${command.name}`,
      }),
    );

    const status = async () => {
      const result = await runHook(['status'], home);
      expect(result.code).toBe(0);
      return JSON.parse(result.output).data.agents as { agent: string; selectedEdition: string }[];
    };
    const edition = (await status()).find(({ agent }) => agent === 'qoder')!.selectedEdition;
    expect(edition).toMatch(/^custom/);
    const qoder = await runHook(['install', '--agent', 'qoder', '--edition', edition], home);
    expect(qoder.code, qoder.output).toBe(0);
    expect(JSON.parse(qoder.output).data.skipped).toEqual([]);
    expect((await status()).find(({ agent }) => agent === 'qwen')).toMatchObject({
      guard: { installed: false },
      trace: { installed: false },
      binding: null,
    });

    const qwen = await runHook(['install', '--agent', 'qwen', '--append'], home, {}, 'project_2');
    expect(JSON.parse(qwen.output).data.skipped).toEqual([]);
    const file = path.join(configDir, 'settings.json');
    const afterBoth = fs.readFileSync(file, 'utf8');
    expect(afterBoth).toContain('hook invoke qoder preToolUse');
    expect(afterBoth).toContain('hook invoke qwen preToolUse');
    expect(afterBoth).toContain('hook invoke qoder postToolUse');
    expect(afterBoth).toContain('hook invoke qwen postToolUse');
    const settings = JSON.parse(afterBoth);
    const qwenTrace = settings.hooks.PostToolUse.flatMap(
      ({ hooks }: { hooks: { command: string }[] }) => hooks,
    ).find(({ command }: { command: string }) => command.includes('hook invoke qwen'));
    expect(qwenTrace.command).toContain('project_2');
    expect(qwenTrace.command).not.toContain('project_1');

    const removed = await runHook(['uninstall', '--agent', 'qoder', '--edition', edition], home);
    expect(JSON.parse(removed.output).data.totalRemoved).toBeGreaterThan(0);
    const afterRemoval = fs.readFileSync(file, 'utf8');
    expect(afterRemoval).not.toContain('hook invoke qoder');
    expect(afterRemoval).toContain('hook invoke qwen');
    expect((await status()).find(({ agent }) => agent === 'qoder')).toMatchObject({
      guard: { installed: false },
      trace: { installed: false },
      binding: null,
    });
  });
});
