import { describe, expect, it } from 'vitest';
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

  it('advertises the Agent trace commands and API flags', async () => {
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
    expect(help).toContain('diagnose');
    expect(help).toContain('findings');
    expect(help).toContain('guard');
    expect(help).toContain('project');
    expect(help).toContain('setup');
    expect(help).toContain('traces');
    // The standalone ingest/backfill product surface is retired; the internal
    // `ingest trace` hook entry stays registered but hidden from help.
    expect(help).not.toContain('ingest');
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

  it('offers one integrated guard setup with agent, fail-mode and trace options', async () => {
    async function helpFor(args: string[]): Promise<string> {
      const chunks: string[] = [];
      const code = await runCli([...args, '--help'], {
        stdout: (s) => chunks.push(s),
        stderr: () => undefined,
      });
      expect(code).toBe(0);
      return chunks.join('');
    }

    const setupHelp = await helpFor(['setup']);
    expect(setupHelp).toContain('guard');
    expect(setupHelp).toContain('status');
    expect(setupHelp).not.toContain('ingest');
    expect(setupHelp).not.toContain('gateway');
    expect(setupHelp).not.toContain('hooks [options]');

    const guardHelp = await helpFor(['setup', 'guard']);
    expect(guardHelp).toContain('--agent');
    expect(guardHelp).toContain('--fail-mode');
    expect(guardHelp).toContain('--uninstall');
    // Trace capture is bundled into guard, so its filtering options live here.
    expect(guardHelp).toContain('--mode');
    expect(guardHelp).toContain('--report-level');

    // The standalone trace-only setup path was removed.
    const ingestStderr: string[] = [];
    const ingestCode = await runCli(['setup', 'ingest'], {
      stdout: () => undefined,
      stderr: (s) => ingestStderr.push(s),
    });
    expect(ingestCode).toBe(2);
  });

  it('runs the guard path for bare setup and reports missing credentials', async () => {
    const stderr: string[] = [];
    const code = await runCli(['setup'], {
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
    expect(stderr.join('')).toContain('MISSING_PROJECT_ID');
  });

  it('rejects removed or unknown setup subcommands', async () => {
    for (const selection of ['hooks', 'ingest']) {
      const chunks: string[] = [];
      const code = await runCli(['setup', selection], {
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
