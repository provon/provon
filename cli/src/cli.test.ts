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
    expect(help).toContain('sync');
    expect(help).toContain('traces');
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

    // `setup gateway` is no longer a subcommand; the setup action rejects it as
    // an unknown selection with the shared input-error envelope.
    const setupGatewayStderr: string[] = [];
    const setupGatewayCode = await runCli(['setup', 'gateway'], {
      stdout: () => undefined,
      stderr: (s) => setupGatewayStderr.push(s),
    });
    expect(setupGatewayCode).toBe(6);
    expect(JSON.parse(setupGatewayStderr.join(''))).toMatchObject({
      ok: false,
      error: { code: 'setup.invalid_selection' },
    });
  });

  it('routes every integration path through provon setup with a shared --agent flag', async () => {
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
    expect(setupHelp).toContain('ingest');
    expect(setupHelp).not.toContain('gateway');
    expect(setupHelp).not.toContain('hooks [options]');

    for (const path of ['guard', 'ingest']) {
      expect(await helpFor(['setup', path])).toContain('--agent');
    }

    expect(await helpFor(['setup', 'guard'])).toContain('--fail-mode');
    expect(await helpFor(['setup', 'guard'])).toContain('--uninstall');
    expect(await helpFor(['setup', 'ingest'])).toContain('--mode');
    expect(await helpFor(['setup', 'ingest'])).not.toContain('--fail-mode');
  });

  it('requires an explicit setup path when stdin is not interactive', async () => {
    const chunks: string[] = [];
    const code = await runCli(['setup'], {
      stdout: (s) => chunks.push(s),
      stderr: (s) => chunks.push(s),
    });
    expect(code).toBe(6);
    expect(chunks.join('')).toContain('setup.choice_required');
  });

  it('rejects unknown setup selections passed as an argument', async () => {
    const chunks: string[] = [];
    const code = await runCli(['setup', 'hooks'], {
      stdout: () => undefined,
      stderr: (s) => chunks.push(s),
    });
    expect(code).toBe(6);
    expect(chunks.join('')).toContain('setup.invalid_selection');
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
