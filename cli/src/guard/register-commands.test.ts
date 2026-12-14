import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliRuntime } from '../cli-runtime.js';
import { registerGuardCommands } from './register-commands.js';

const mocks = vi.hoisted(() => ({ dispatchGuard: vi.fn(async (_argv: string[]) => undefined) }));

vi.mock('../agent-hooks/runtime/guard.js', () => ({
  dispatchGuard: mocks.dispatchGuard,
}));

function runtime(): CliRuntime {
  return { stdout: () => undefined, stderr: () => undefined } as unknown as CliRuntime;
}

async function parse(argv: string[]): Promise<void> {
  const program = new Command();
  // Mirror the global options declared on the root CLI program.
  program.option('--api-key <key>').option('--project <id>');
  registerGuardCommands(program, runtime());
  await program.parseAsync(argv, { from: 'user' });
}

describe('guard evaluate argv alignment', () => {
  beforeEach(() => {
    mocks.dispatchGuard.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes parsed positionals for the canonical hook invocation', async () => {
    await parse(['guard', 'evaluate', 'claude', 'PreToolUse']);
    expect(mocks.dispatchGuard).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchGuard).toHaveBeenCalledWith(['claude', 'PreToolUse']);
  });

  it('does not shift when global options precede the subcommand', async () => {
    await parse(['--api-key', 'sk_test', 'guard', 'evaluate', 'codex', 'stop']);
    expect(mocks.dispatchGuard).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchGuard).toHaveBeenCalledWith(['codex', 'stop']);
  });

  it('tolerates global options attached with equals syntax', async () => {
    await parse(['--project=proj_1', 'guard', 'evaluate', 'pi', 'session_start']);
    expect(mocks.dispatchGuard).toHaveBeenCalledWith(['pi', 'session_start']);
  });
});
