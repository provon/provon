import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliRuntime } from '../cli-runtime.js';
import { registerIngestCommands } from './register-commands.js';

const mocks = vi.hoisted(() => ({ dispatch: vi.fn(async (_argv: string[]) => undefined) }));

vi.mock('../agent-hooks/runtime/dispatch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../agent-hooks/runtime/dispatch.js')>();
  return { ...actual, dispatch: mocks.dispatch };
});

const TRACE_ENV_KEYS = [
  'PROVON_TRACE_MODE',
  'PROVON_TRACE_REPORT_LEVEL',
  'PROVON_TRACE_PATH',
  'PROVON_TRACE_DISABLE',
] as const;

function runtime(): CliRuntime {
  return { stdout: () => undefined, stderr: () => undefined } as unknown as CliRuntime;
}

async function parse(argv: string[]): Promise<void> {
  const program = new Command();
  program.option('--api-key <key>').option('--project <id>');
  registerIngestCommands(program, runtime());
  await program.parseAsync(argv, { from: 'user' });
}

describe('ingest trace argv alignment', () => {
  const previous = new Map<string, string | undefined>();

  beforeEach(() => {
    mocks.dispatch.mockClear();
    for (const key of TRACE_ENV_KEYS) {
      previous.set(key, process.env[key]);
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of TRACE_ENV_KEYS) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('passes parsed positionals and maps flags to the trace env contract', async () => {
    await parse(['ingest', 'trace', 'claude', 'stop', '--mode', 'all', '--disable', '1']);
    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
    expect(mocks.dispatch).toHaveBeenCalledWith(['claude', 'stop']);
    expect(process.env.PROVON_TRACE_MODE).toBe('all');
    expect(process.env.PROVON_TRACE_DISABLE).toBe('1');
  });

  it('does not shift when a global option precedes the subcommand', async () => {
    await parse(['--api-key', 'sk_test', 'ingest', 'trace', 'codex', 'stop', '--path', '/tmp/x']);
    expect(mocks.dispatch).toHaveBeenCalledWith(['codex', 'stop']);
    expect(process.env.PROVON_TRACE_PATH).toBe('/tmp/x');
  });
});
