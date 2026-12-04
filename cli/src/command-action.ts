import { Command } from 'commander';
import type { CliApiClient } from './api-client.js';
import { createApiClient } from './api-client-factory.js';
import {
  CliApiError,
  CliCommandInputError,
  CliConfigError,
  CliHandledError,
  errorMessage,
} from './cli-errors.js';
import type { CliRuntime } from './cli-runtime.js';
import { writeFailure } from './output.js';

export function configureCommandIo(command: Command, runtime: CliRuntime): void {
  command.exitOverride();
  command.configureOutput({
    writeOut: runtime.stdout,
    writeErr: runtime.stderr,
    // Usage errors are rendered as the same JSON failure envelope as command
    // failures; Commander must not print its plain-text `error: …` line.
    outputError: () => {},
  });
}

export async function runApiAction(
  runtime: CliRuntime,
  command: Command,
  action: (client: CliApiClient) => Promise<void>,
): Promise<void> {
  return runCommandAction(runtime, async () => {
    const client = await createApiClient(runtime, command);
    await action(client);
  });
}

/**
 * Returns a Commander action function that creates an API client and runs the
 * provided callback. Keeps command modules free of the `() => runApiAction(...)`
 * wrapper boilerplate.
 */
export function defineApiCommand<TArgs extends unknown[]>(
  runtime: CliRuntime,
  command: Command,
  action: (client: CliApiClient, ...args: TArgs) => Promise<void>,
): (...args: TArgs) => Promise<void> {
  return (...args) =>
    runApiAction(runtime, command, async (client) => {
      await action(client, ...args);
    });
}

/**
 * Runs an action with SIGINT/SIGTERM wiring. The action receives an
 * `AbortSignal` that is triggered when the process is interrupted. Cleanup of
 * the signal handlers is guaranteed in the `finally` block.
 */
export async function runLongRunningAction(
  runtime: CliRuntime,
  action: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  return runCommandAction(runtime, async () => {
    const abort = new AbortController();
    const stop = () => abort.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      await action(abort.signal);
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  });
}

export async function runCommandAction(
  runtime: CliRuntime,
  action: () => Promise<void>,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    const rendered = renderCliError(error);
    writeFailure(runtime, rendered);
    throw new CliHandledError(rendered.exitCode);
  }
}

function renderCliError(error: unknown): {
  code: string;
  message: string;
  retryable: boolean;
  details: Record<string, unknown>;
  exitCode: number;
} {
  if (error instanceof CliConfigError) {
    return {
      code: error.code,
      message: error.message,
      retryable: false,
      details: {},
      exitCode: 3,
    };
  }
  if (error instanceof CliCommandInputError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      details: error.details,
      exitCode: error.exitCode,
    };
  }
  if (error instanceof CliApiError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      details: {
        ...(error.status === undefined ? {} : { status: error.status }),
        ...(error.body === undefined ? {} : { body: error.body }),
      },
      exitCode: exitCodeForApiError(error),
    };
  }
  return {
    code: 'cli.unexpected_error',
    message: errorMessage(error),
    retryable: false,
    details: {},
    exitCode: 1,
  };
}

function exitCodeForApiError(error: CliApiError): number {
  if (error.status === 401) return 3;
  if (error.status === 403) return 4;
  if (error.status === 404) return 5;
  if (error.status === 408) return 8;
  if (error.retryable) return 7;
  if (error.status !== undefined && error.status >= 400 && error.status < 500) return 6;
  return 1;
}
