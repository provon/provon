import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import packageJson from '../package.json';
import { runCli } from './cli.js';

describe('provon CLI', () => {
  it('exits 2 on unknown commands', async () => {
    const code = await runCli(['dev', '--unknown'], {
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(code).toBe(2);
  });

  it('renders argument errors with the same JSON failure envelope', async () => {
    const chunks: string[] = [];
    const code = await runCli(['traces', 'get'], {
      stdout: () => undefined,
      stderr: (s) => chunks.push(s),
    });
    expect(code).toBe(2);
    expect(JSON.parse(chunks.join(''))).toMatchObject({
      ok: false,
      error: { code: 'cli.invalid_arguments' },
    });
  });

  it('does not advertise a dev command', async () => {
    const chunks: string[] = [];
    const code = await runCli(['--help'], {
      stdout: (s) => chunks.push(s),
      stderr: () => undefined,
    });
    expect(code).toBe(0);
    expect(chunks.join('')).not.toContain('dev');
  });

  it('advertises the hook/plugin install surface and API flags', async () => {
    const chunks: string[] = [];
    const code = await runCli(['--help'], {
      stdout: (s) => chunks.push(s),
      stderr: () => undefined,
    });

    const help = chunks.join('');
    expect(code).toBe(0);
    expect(help).toContain('--api-key');
    expect(help).toContain('--project');
    expect(help).toContain('--profile');
    expect(help).toContain('auth');
    expect(help).toContain('config');
    expect(help).toContain('guides');
    expect(help).not.toContain('findings');
    expect(help).toMatch(/^\s+hook\b/m);
    expect(help).toMatch(/^\s+plugin\b/m);
    expect(help).toContain('project');
    expect(help).toMatch(/^\s+runner\b/m);
    expect(help).toContain('traces');
    // The old guard/setup/ingest product surface is gone; the unified runtime
    // entry stays hidden under `hook invoke`.
    expect(help).not.toMatch(/^\s+(setup|guard|ingest|runtime)\b/m);
    expect(help).not.toContain('sync');
    expect(help).not.toContain('transcripts');
    expect(help).not.toContain('telemetry');
    expect(help).not.toContain('--api-url');
  });

  it('does not expose OTLP ingest or smoke commands from the user-facing telemetry commands', async () => {
    const chunks: string[] = [];
    const code = await runCli(['traces', '--help'], {
      stdout: (s) => chunks.push(s),
      stderr: () => undefined,
    });

    const help = chunks.join('');
    expect(code).toBe(0);
    expect(help).toContain('list');
    expect(help).toContain('search');
    expect(help).toContain('summarize');
    expect(help).toContain('stats');
    expect(help).toContain('conversations');
    expect(help).toContain('conversation-traces');
    expect(help).toContain('users');
    expect(help).toContain('span');
    expect(help).not.toContain('analyze');
    expect(help).not.toContain('ingest');
    expect(help).not.toContain('smoke');
  });

  it('does not register the hidden mcp and gateway command groups', async () => {
    const chunks: string[] = [];
    const code = await runCli(['--help'], {
      stdout: (s) => chunks.push(s),
      stderr: () => undefined,
    });

    const help = chunks.join('');
    expect(code).toBe(0);
    expect(help).not.toContain('mcp');
    expect(help).not.toContain('gateway');

    for (const args of [['mcp'], ['gateway']]) {
      const unknown = await runCli(args, {
        stdout: () => undefined,
        stderr: () => undefined,
      });
      expect(unknown).toBe(2);
    }

    // `setup gateway` is not a setup subcommand; Commander rejects it as an
    // unknown command with the shared argument-error envelope.
    const setupGatewayStderr: string[] = [];
    const setupGatewayCode = await runCli(['setup', 'gateway'], {
      stdout: () => undefined,
      stderr: (s) => setupGatewayStderr.push(s),
    });
    expect(setupGatewayCode).toBe(2);
    expect(JSON.parse(setupGatewayStderr.join(''))).toMatchObject({
      ok: false,
      error: { code: 'cli.invalid_arguments' },
    });
  });

  it('offers one integrated hook install with agent, fail-mode and trace options', async () => {
    async function helpFor(args: string[]): Promise<string> {
      const chunks: string[] = [];
      const code = await runCli([...args, '--help'], {
        stdout: (s) => chunks.push(s),
        stderr: () => undefined,
      });
      expect(code).toBe(0);
      return chunks.join('');
    }

    const hookHelp = await helpFor(['hook']);
    expect(hookHelp).toContain('install');
    expect(hookHelp).toContain('uninstall');
    expect(hookHelp).toContain('status');
    // The runtime invoke entry is hidden from the group help.
    expect(hookHelp).not.toContain('invoke');

    const installHelp = await helpFor(['hook', 'install']);
    expect(installHelp).toContain('--agent');
    expect(installHelp).toContain('--fail-mode');
    // Trace capture is bundled into the hook, so its filtering options live here.
    expect(installHelp).toContain('--mode');
    expect(installHelp).toContain('--report-level');

    const pluginHelp = await helpFor(['plugin']);
    expect(pluginHelp).toContain('install');
    expect(pluginHelp).toContain('uninstall');
    expect(pluginHelp).toContain('status');
  });

  it('runs hook install and reports missing credentials', async () => {
    const stderr: string[] = [];
    const code = await runCli(['hook', 'install'], {
      env: { HOME: '/nonexistent-provon-home', PATH: '/usr/bin:/bin' },
      authStore: {
        configPath: () => '/tmp/provon-empty-test-config.json',
        read: async () => null,
        write: async () => '/tmp/provon-empty-test-config.json',
        remove: async () => undefined,
      },
      stdout: () => undefined,
      stderr: (s) => stderr.push(s),
    });
    expect(code).toBe(6);
    expect(stderr.join('')).toContain('hook.install.missing_project_api_key');
  });

  it('exposes the task runner lifecycle commands', async () => {
    const chunks: string[] = [];
    const code = await runCli(['runner', '--help'], {
      stdout: (s) => chunks.push(s),
      stderr: () => undefined,
    });
    expect(code).toBe(0);
    const help = chunks.join('');
    for (const command of ['start', 'run', 'stop', 'status', 'logs']) {
      expect(help).toMatch(new RegExp(`^\\s+${command}\\b`, 'm'));
    }
  });

  it('persists device identity on first runner status and reuses it on the next start', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-runner-identity-'));
    try {
      const env = { PROVON_RUNNER_DIR: directory, HOME: directory };
      const readStatus = async () => {
        const stdout: string[] = [];
        const code = await runCli(['runner', 'status'], {
          env,
          stdout: (chunk) => stdout.push(chunk),
          stderr: () => undefined,
        });
        expect(code).toBe(0);
        return JSON.parse(stdout.join('')) as {
          data: { deviceId: string; deviceName: string; running: boolean };
        };
      };
      const first = await readStatus();
      expect(first.data.deviceId).toBeTruthy();
      expect(first.data.running).toBe(false);

      const startCode = await runCli(['runner', 'run'], {
        env,
        stdout: () => undefined,
        stderr: () => undefined,
      });
      expect(startCode).toBe(3);
      const second = await readStatus();
      expect(second.data.deviceId).toBe(first.data.deviceId);
      const persisted = JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')) as {
        deviceId: string;
      };
      expect(persisted.deviceId).toBe(first.data.deviceId);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects removed commands and unknown hook subcommands', async () => {
    for (const args of [
      ['setup'],
      ['runtime', 'start'],
      ['hook', 'frobnicate'],
      ['plugin', 'install', 'hermes'],
    ]) {
      const chunks: string[] = [];
      const code = await runCli(args, {
        stdout: () => undefined,
        stderr: (s) => chunks.push(s),
      });
      expect(code).toBe(2);
      expect(chunks.join('')).toContain('cli.invalid_arguments');
    }
  });

  it('shows help instead of silently succeeding when called without arguments', async () => {
    const chunks: string[] = [];
    const code = await runCli([], {
      stdout: (s) => chunks.push(s),
      stderr: () => undefined,
    });
    expect(code).toBe(0);
    expect(chunks.join('')).toContain('Usage: provon');
  });

  it('--version prints the version read from package.json', async () => {
    const chunks: string[] = [];
    const code = await runCli(['--version'], {
      stdout: (s) => chunks.push(s),
      stderr: () => undefined,
    });
    expect(code).toBe(0);
    expect(chunks.join('')).toContain(packageJson.version);
  });

  it.each(['eval', 'import'])('does not expose offline %s commands', async (command) => {
    const code = await runCli([command], {
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(code).toBe(2);
  });
});
