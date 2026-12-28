import { Command, InvalidArgumentError } from 'commander';
import type { CliRuntime } from '../cli-runtime.js';
import { configureCommandIo, runApiAction } from '../command-action.js';
import { writeSuccess } from '../output.js';

interface MemoryReconcileOptions {
  apply?: boolean;
  since?: number;
}

interface MemoryReconcileResponse {
  reconciliation: unknown;
}

export function registerMemoryCommands(program: Command, runtime: CliRuntime): void {
  const memory = new Command('memory').description(
    'Reconcile the shared project memory library against new conversation evidence.',
  );
  configureCommandIo(memory, runtime);

  const reconcile = memory
    .command('reconcile')
    .description('Plan or apply memory reconciliation; dry-run unless --apply is passed.')
    .option('--apply', 'apply the validated plan; without it nothing is written')
    .option(
      '--since <timestamp>',
      'evidence window start as a non-negative Unix timestamp in milliseconds',
      parseTimestamp,
    );
  reconcile.action((options: MemoryReconcileOptions) =>
    runApiAction(runtime, reconcile, async (client) => {
      client.requireProjectId();
      const response = await client.memory.reconcile<MemoryReconcileResponse>({
        ...(options.apply ? { apply: true } : {}),
        ...(options.since === undefined ? {} : { sinceMs: options.since }),
      });
      writeSuccess(runtime, response.reconciliation);
    }),
  );
  program.addCommand(memory);
}

function parseTimestamp(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new InvalidArgumentError('expected a non-negative Unix timestamp in milliseconds');
  }
  return parsed;
}
