import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';
import type { AuthStore } from '../auth-store.js';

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
): Promise<{ code: number; output: string }> {
  const chunks: string[] = [];
  const code = await runCli(['--api-key', 'sk_test', '--project', 'project_1', 'hook', ...args], {
    env: { HOME: home, SHELL: '/bin/zsh', ...env },
    authStore,
    stdout: (chunk) => chunks.push(chunk),
    stderr: (chunk) => chunks.push(chunk),
  });
  return { code, output: chunks.join('') };
}

afterEach(() => {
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
    const unknown = await runHook(['install', '--agent', 'hermes'], home);
    expect(unknown.code).toBe(6);
    expect(unknown.output).toContain('hook.install.unknown_agent');
    expect(unknown.output).not.toContain('deepseek-harness');

    const dsh = await runHook(['install', '--agent', 'deepseek-harness'], home);
    expect(dsh.code).toBe(6);
    expect(dsh.output).toContain('hook.install.dsh_uses_plugin');
    expect(dsh.output).toContain('provon plugin install dsh');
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
    });
  });
});
