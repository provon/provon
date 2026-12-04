import { spawn } from 'node:child_process';
import { formatCliError, getCliExitCode } from './cli-errors.js';
import { readCliVersion } from './package-version.js';
import { createCliProgram } from './program.js';
import { writeFailure } from './output.js';
import { fileAuthStore, type AuthStore } from './auth-store.js';

/**
 * Programmatic entrypoint for the CLI. The binary is a thin wrapper in
 * `bin.ts` that calls `runCli(process.argv.slice(2))`.
 *
 * Kept as an exported function so tests can drive it without spawning a
 * child process.
 */
export interface RunCliOptions {
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  authStore?: AuthStore;
  openUrl?: (url: string) => Promise<void>;
  readStdin?: () => Promise<Uint8Array>;
}

export async function runCli(argv: readonly string[], opts: RunCliOptions = {}): Promise<number> {
  const stdout = opts.stdout ?? ((s: string) => process.stdout.write(s));
  const stderr = opts.stderr ?? ((s: string) => process.stderr.write(s));
  const program = createCliProgram({
    version: await readCliVersion(),
    stdout,
    stderr,
    runtime: {
      fetchImpl: opts.fetch ?? fetch,
      env: opts.env ?? process.env,
      authStore: opts.authStore ?? fileAuthStore,
      openUrl: opts.openUrl ?? openUrl,
      readStdin: opts.readStdin ?? readStdin,
    },
  });

  try {
    await program.parseAsync(argv.length === 0 ? ['--help'] : argv, { from: 'user' });
  } catch (err) {
    const exitCode = getCliExitCode(err);
    if (exitCode !== undefined) {
      if (exitCode === 2) {
        writeFailure(
          { stdout, stderr },
          {
            code: 'cli.invalid_arguments',
            message: (err instanceof Error ? err.message : String(err)).replace(/^error:\s*/, ''),
          },
        );
      }
      return exitCode;
    }

    stderr(formatCliError(err));
    return 1;
  }

  return 0;
}

async function readStdin(): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function openUrl(url: string): Promise<void> {
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.unref();
    setTimeout(resolve, 0);
  });
}
