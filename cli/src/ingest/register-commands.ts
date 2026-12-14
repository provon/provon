// Ingest command registration.
//
//   provon ingest sync <path>  — backfill persisted transcript directories
//   provon ingest trace        — runtime entry invoked by trace hooks (internal)
//
// Live trace hook installation lives under `provon setup ingest`; agent-hook
// installers are shared with that command, while this module owns backfill and
// the runtime trace entry.

import { resolve } from 'node:path';
import { Command } from 'commander';
import { CliCommandInputError } from '../cli-errors.js';
import { type CliRuntime, type GlobalOptions } from '../cli-runtime.js';
import { configureCommandIo, defineApiCommand, runLongRunningAction } from '../command-action.js';
import { parsePositiveInteger, expandHomePath } from '../parsing.js';
import { writeFailure, writeSuccess } from '../output.js';
import { localOtelResourceAttributes } from './local-resource-attrs.js';
import {
  dispatch,
  applyTraceFlagValues,
  type TraceFlagValues,
} from '../agent-hooks/runtime/dispatch.js';
import { createSyncStateStore } from './sync/state-store.js';
import { runSyncOnce, type RunSyncOnceInput, type ToolOutputMode } from './sync/sync-runner.js';
import { watchSync } from './sync/watcher.js';

interface SyncOptions {
  once?: boolean;
  dryRun?: boolean;
  printSample?: boolean;
  includeToolOutput?: string;
  pollInterval?: number;
  settleMs?: number;
  maxPayloadBytes?: number;
}

const TOOL_OUTPUT_MODES = new Set<ToolOutputMode>(['truncated', 'none', 'full']);

export function registerIngestCommands(program: Command, runtime: CliRuntime): void {
  const ingest = new Command('ingest').description(
    'Backfill agent sessions with sync and serve the trace-hook runtime entry.',
  );

  // ---- ingest sync ----
  const sync = new Command('sync')
    .description('Backfill local agent transcript directories to Provon traces.')
    .argument('<path>', 'local agent transcript directory, e.g. ~/.claude/projects/')
    .option('--once', 'run one backfill pass and exit')
    .option('--dry-run', 'parse and summarize changes without uploading')
    .option('--print-sample', 'include a small OTLP payload sample in output')
    .option(
      '--include-tool-output <mode>',
      'tool output handling: truncated, none, or full',
      'truncated',
    )
    .option('--poll-interval <ms>', 'watch-mode rescan interval', parsePositiveInteger, 30_000)
    .option('--settle-ms <ms>', 'watch-mode debounce interval', parsePositiveInteger, 1_000)
    .option(
      '--max-payload-bytes <n>',
      'maximum bytes per OTLP upload payload',
      parsePositiveInteger,
      8 * 1024 * 1024,
    );
  configureCommandIo(sync, runtime);

  sync.action(
    defineApiCommand(runtime, sync, async (client, pathArg: string, options: SyncOptions) => {
      const rootPath = resolve(expandHomePath(pathArg, runtime.env));
      const global = sync.optsWithGlobals<GlobalOptions>();
      const stateStore = createSyncStateStore({
        env: runtime.env,
        sourcePath: rootPath,
        apiUrl: client.resolvedApiUrl,
        ...(client.resolvedProjectId ? { projectId: client.resolvedProjectId } : {}),
        ...(global.profile ? { profile: global.profile } : {}),
      });
      const includeToolOutput = parseToolOutputMode(options.includeToolOutput);
      const syncInput: RunSyncOnceInput = {
        rootPath,
        client,
        stateStore,
        dryRun: options.dryRun === true,
        printSample: options.printSample === true,
        includeToolOutput,
        maxPayloadBytes: options.maxPayloadBytes,
        resourceAttributes: localOtelResourceAttributes(),
      };

      if (options.once === true) {
        const result = await runSyncOnce(syncInput);
        if (result.failures.length > 0) {
          throw new CliCommandInputError(
            'ingest.sync.upload_failed',
            `${result.failures.length} file(s) failed to sync: ${result.failures[0]!.message}`,
            {
              exitCode: 7,
              retryable: true,
              details: {
                failures: result.failures,
                scannedFiles: result.scannedFiles,
                changedFiles: result.changedFiles,
                uploadedFiles: result.uploadedFiles,
              },
            },
          );
        }
        writeSuccess(runtime, result);
        return;
      }

      await runLongRunningAction(runtime, async (signal) => {
        await watchSync({
          ...syncInput,
          pollIntervalMs: options.pollInterval ?? 30_000,
          settleMs: options.settleMs ?? 1_000,
          signal,
          onResult: (result) => {
            if (result.failures.length > 0) {
              writeFailure(runtime, {
                code: 'ingest.sync.upload_failed',
                message: `${result.failures.length} file(s) failed to sync: ${result.failures[0]!.message}`,
                retryable: true,
                details: { failures: result.failures },
              });
              return;
            }
            if (result.changedFiles > 0 || result.scannedFiles === 0) {
              writeSuccess(runtime, { ...result, watching: true });
            }
          },
          onWatcherError: (error) => {
            writeFailure(runtime, {
              code: 'ingest.sync.watch_error',
              message: error instanceof Error ? error.message : String(error),
              retryable: true,
            });
          },
        });
      });
    }),
  );
  ingest.addCommand(sync);

  // ---- ingest trace (internal runtime entry) ----
  const trace = new Command('trace')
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
  ingest.addCommand(trace);

  program.addCommand(ingest);
}

function parseToolOutputMode(value: string | undefined): ToolOutputMode {
  const normalized = value ?? 'truncated';
  if (TOOL_OUTPUT_MODES.has(normalized as ToolOutputMode)) return normalized as ToolOutputMode;
  throw new CliCommandInputError(
    'ingest.sync.invalid_tool_output_mode',
    `Invalid --include-tool-output value: ${value ?? ''}`,
    { details: { allowed: [...TOOL_OUTPUT_MODES] } },
  );
}
