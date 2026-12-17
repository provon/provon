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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-setup-'));
  dirs.push(dir);
  return dir;
}

function hooksOf(projectDir: string): Record<string, unknown> | undefined {
  const settingsPath = path.join(projectDir, '.claude', 'settings.json');
  if (!fs.existsSync(settingsPath)) return undefined;
  return (JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { hooks?: Record<string, unknown> })
    .hooks;
}

async function runSetup(
  args: string[],
  home: string,
  env: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
  const chunks: string[] = [];
  const code = await runCli(['--api-key', 'sk_test', '--project', 'project_1', 'setup', ...args], {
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

describe('provon setup guard|ingest', () => {
  it('installs guard together with the required trace companion and removes guard alone', async () => {
    const home = tempDir();
    const projectDir = tempDir();

    expect(
      (await runSetup(['guard', '--agent', 'claude-code', '--project-dir', projectDir], home)).code,
    ).toBe(0);
    let hooks = hooksOf(projectDir);
    expect(hooks?.PreToolUse).toBeDefined();
    // Guard's incremental contract needs the trace capture, so `setup guard`
    // installs the trace component as a companion.
    expect(hooks?.PostToolUse).toBeDefined();

    expect(
      (await runSetup(['ingest', '--agent', 'claude-code', '--project-dir', projectDir], home))
        .code,
    ).toBe(0);
    hooks = hooksOf(projectDir);
    expect(hooks?.PreToolUse).toBeDefined();
    expect(hooks?.PostToolUse).toBeDefined();

    expect(
      (
        await runSetup(
          ['guard', '--agent', 'claude-code', '--project-dir', projectDir, '--uninstall'],
          home,
        )
      ).code,
    ).toBe(0);
    hooks = hooksOf(projectDir);
    // `setup guard --uninstall` removes only guard; trace stays independently.
    expect(hooks?.PreToolUse).toBeUndefined();
    expect(hooks?.PostToolUse).toBeDefined();
  });

  it('reports the bundled components in the guard setup result', async () => {
    const home = tempDir();
    const projectDir = tempDir();
    const chunks: string[] = [];
    const code = await runCli(
      [
        '--api-key',
        'sk_test',
        '--project',
        'project_1',
        'setup',
        'guard',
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
    const output = JSON.parse(chunks.join('')) as { data: { components: string[] } };
    expect(output.data.components).toEqual(['guard', 'trace']);
  });

  it('rejects agents without hook support', async () => {
    const home = tempDir();
    const result = await runSetup(['guard', '--agent', 'hermes'], home);

    expect(result.code).toBe(6);
    expect(result.output).toContain('setup.hooks.unknown_agent');
    expect(result.output).toContain('deepseek-harness');
  });

  it('skips trace installation for DeepSeek Harness', async () => {
    const home = tempDir();
    const dshHome = tempDir();
    const result = await runSetup(['ingest', '--agent', 'deepseek-harness'], home, {
      DSH_HOME: dshHome,
    });

    expect(result.code).toBe(0);
    expect(result.output).toContain('dsh trace capture is not available');
    expect(fs.existsSync(path.join(dshHome, 'provon-trace-plugin.mjs'))).toBe(false);
  });

  it('refuses to install hooks from a browser-login credential alone', async () => {
    const home = tempDir();
    const projectDir = tempDir();
    const chunks: string[] = [];
    const code = await runCli(
      ['setup', 'guard', '--agent', 'claude-code', '--project-dir', projectDir],
      {
        env: { HOME: home, SHELL: '/bin/zsh' },
        authStore: userAccessAuthStore,
        stdout: (chunk) => chunks.push(chunk),
        stderr: (chunk) => chunks.push(chunk),
      },
    );

    expect(code).toBe(6);
    expect(chunks.join('')).toContain('setup.hooks.missing_project_api_key');
    expect(fs.existsSync(path.join(projectDir, '.claude', 'settings.json'))).toBe(false);
  });

  it('installs from PROVON_API_KEY and PROVON_PROJECT_ID when no profile exists', async () => {
    const home = tempDir();
    const projectDir = tempDir();
    const chunks: string[] = [];
    const code = await runCli(
      ['setup', 'guard', '--agent', 'claude-code', '--project-dir', projectDir],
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

  it('reports installed guard and trace components per agent', async () => {
    const home = tempDir();
    const projectDir = tempDir();
    expect(
      (await runSetup(['guard', '--agent', 'claude-code', '--project-dir', projectDir], home)).code,
    ).toBe(0);

    const chunks: string[] = [];
    const code = await runCli(['setup', 'status', '--project-dir', projectDir], {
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

  it('reports the dsh trace companion skip when installing guard', async () => {
    const home = tempDir();
    const dshHome = tempDir();
    const result = await runSetup(['guard', '--agent', 'deepseek-harness'], home, {
      DSH_HOME: dshHome,
    });

    expect(result.code).toBe(0);
    // Guard itself is installed; the CLI orchestration still skips dsh trace.
    expect(result.output).toContain('provon-guard-plugin.mjs');
    expect(result.output).toContain('dsh trace capture is not available');
  });
});
