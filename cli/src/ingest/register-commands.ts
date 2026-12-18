// Internal hook runtime entry.
//
//   provon ingest trace <source> <hook> — invoked by installed trace hooks.
//
// Trace capture is an implementation companion of `provon setup guard`: the
// guard integration installs the trace component and the guard decision and
// diagnostics read the resulting trace evidence. There is no standalone,
// user-facing ingest command anymore, so the whole `ingest` group is hidden
// from help while the argv contract stays stable for installed hooks and the
// lightweight `provon-ingest-trace` entry.

import { Command } from 'commander';
import { type CliRuntime } from '../cli-runtime.js';
import { configureCommandIo } from '../command-action.js';
import {
  dispatch,
  applyTraceFlagValues,
  type TraceFlagValues,
} from '../agent-hooks/runtime/dispatch.js';

export function registerIngestCommands(program: Command, runtime: CliRuntime): void {
  // Hidden from top-level help: this group only backs the installed hook
  // runtime contract (`provon ingest trace …`).
  const ingest = program
    .command('ingest', { hidden: true })
    .description('Internal runtime entry for installed agent hooks.');

  // ---- ingest trace (internal runtime entry) ----
  const trace = ingest
    .command('trace')
    .description('Runtime trace entry invoked by installed hooks. Not intended for manual use.')
    .argument('[source]', 'trace source (claude, codex, opencode, dsh, cursor, pi)')
    .argument('[hook]', 'hook event name')
    .option('--mode <coding|coding_write|in_repo|all>', 'report mode override')
    .option('--report-level <full|summary>', 'report level override')
    .option('--disable <0|1>', 'disable tracing')
    .option('--path <dir>', 'session directory filter');
  configureCommandIo(trace, runtime);

  trace.action(async (source?: string, hook?: string, options?: TraceFlagValues) => {
    // Commander has already parsed the flags; map them to the same env contract
    // the raw-argv entry uses. Do not slice process.argv: a leading global
    // option (e.g. `provon --api-key … ingest trace …`) shifts a fixed slice.
    applyTraceFlagValues({
      mode: options?.mode,
      reportLevel: options?.reportLevel,
      path: options?.path,
      disable: options?.disable,
    });
    await dispatch([source ?? '', hook ?? '']);
  });
}
