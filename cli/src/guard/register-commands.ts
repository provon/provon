// Guard runtime registration.
//
//   provon guard evaluate — runtime PreToolUse decision entry (internal)
//
// User-facing guard installation lives under `provon setup guard`; this command
// remains the synchronous entry point invoked by installed hooks.

import { Command } from 'commander';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo } from '../command-action.js';
import { dispatchGuard } from '../agent-hooks/runtime/guard.js';

export function registerGuardCommands(program: Command, runtime: CliRuntime): void {
  const guard = new Command('guard').description(
    'Evaluate agent tool calls against project guardrail policy.',
  );

  const evaluate = new Command('evaluate')
    .description(
      'Runtime PreToolUse decision entry invoked by installed guard hooks. Not intended for manual use.',
    )
    .argument('[source]', 'hook source (claude, codex, cursor, opencode, dsh, pi)')
    .argument('[hook]', 'hook event name');
  configureCommandIo(evaluate, runtime);

  evaluate.action(async (source?: string, hook?: string) => {
    // Use Commander-parsed positionals. A fixed process.argv.slice(4) shifts
    // when global options (e.g. `provon --api-key … guard evaluate …`) precede
    // the subcommand and would feed `guard`/`evaluate` as source/hook.
    await dispatchGuard([source ?? '', hook ?? '']);
  });

  guard.addCommand(evaluate);
  configureCommandIo(guard, runtime);
  program.addCommand(guard);
}
