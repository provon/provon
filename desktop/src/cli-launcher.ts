import { access, appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
const marker = '# Provon Desktop CLI shim';
const shellPathMarker = '# Provon Desktop CLI';
/** The CLI's own dsh plugin operations allow 120s; keep room for them to report failures. */
const CLI_TIMEOUT_MS = 180_000;

export async function installLauncher(input: {
  launcher: string;
  executable: string;
  entry: string;
  config: string;
  apiOrigin: string;
}): Promise<void> {
  await access(input.entry);
  await mkdir(dirname(input.launcher), { recursive: true, mode: 0o700 });
  const existing = await readFile(input.launcher, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (existing !== null && !existing.startsWith(`#!/bin/sh\n${marker}`)) {
    throw new Error(`Another program owns ${input.launcher}.`);
  }
  const script = `#!/bin/sh\n${marker}
export ELECTRON_RUN_AS_NODE=1
export PROVON_CONFIG_FILE=${quote(input.config)}
export PROVON_HOOK_LAUNCHER=${quote(input.launcher)}
export PROVON_API_URL=${quote(input.apiOrigin)}
exec ${quote(input.executable)} ${quote(input.entry)} "$@"
`;
  const tmp = `${input.launcher}.${process.pid}.tmp`;
  await writeFile(tmp, script, { mode: 0o755 });
  await rename(tmp, input.launcher);
}

/**
 * Makes the launcher discoverable in new interactive shells so the terminal
 * instructions shown by the Workbench (`provon hook install`) work without
 * absolute paths. Existing PATH entries and the user's shell config are left
 * intact; the added line is idempotent.
 */
export async function ensureShellPath(
  binDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (env['PROVON_DESKTOP_SKIP_SHELL_PATH'] === '1') return;
  const shell = env['SHELL'] ?? '';
  const home = env['HOME']?.trim() || homedir();
  const target = shellConfigTarget(shell, home, env, binDir);
  let existing = '';
  try {
    existing = await readFile(target.file, 'utf8');
  } catch {
    /* create the rc file below when needed */
  }
  if (existing.includes(target.line)) return;
  await mkdir(dirname(target.file), { recursive: true });
  await appendFile(target.file, `\n${shellPathMarker}\n${target.line}\n`, 'utf8');
}

function shellConfigTarget(
  shell: string,
  home: string,
  env: NodeJS.ProcessEnv,
  binDir: string,
): { file: string; line: string } {
  if (shell.endsWith('/fish')) {
    const configHome = env['XDG_CONFIG_HOME']?.trim() || join(home, '.config');
    const escaped = binDir.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
    return {
      file: join(configHome, 'fish', 'config.fish'),
      line: `fish_add_path '${escaped}'`,
    };
  }
  if (shell.endsWith('/zsh')) {
    const configHome = env['ZDOTDIR']?.trim() || home;
    return { file: join(configHome, '.zshrc'), line: posixPathLine(binDir) };
  }
  if (shell.endsWith('/bash')) {
    const loginFile = ['.bash_profile', '.bash_login', '.profile']
      .map((name) => join(home, name))
      .find((file) => existsSync(file));
    return {
      file: loginFile ?? join(home, '.profile'),
      line: posixPathLine(binDir),
    };
  }
  return { file: join(home, '.profile'), line: posixPathLine(binDir) };
}

function posixPathLine(binDir: string): string {
  const escaped = binDir.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `export PATH="${escaped}:$PATH"`;
}

export function cliRunner(launcher: string) {
  return async <T>(args: string[], extra: Record<string, string> = {}): Promise<T> => {
    // A terminal that launched the app may already point at a different tenant.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('PROVON_')),
    );
    const { stdout } = await run(launcher, args, {
      env: { ...env, ...extra },
      timeout: CLI_TIMEOUT_MS,
    }).catch((error: unknown) => {
      const detail = cliErrorDetail(error);
      throw new Error(
        `The CLI could not complete "${args.slice(0, 2).join(' ')}"${detail ? `: ${detail}` : ''}.`,
      );
    });
    return JSON.parse(stdout).data;
  };
}

function cliErrorDetail(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const stderr = (error as { stderr?: unknown }).stderr;
  if (typeof stderr !== 'string') return '';
  const detail =
    cliFailureMessage(stderr) ??
    stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1);
  return detail ? detail.slice(0, 200).replace(/\.$/, '') : '';
}

function cliFailureMessage(stderr: string): string | null {
  try {
    const parsed = JSON.parse(stderr.trim()) as {
      ok?: unknown;
      error?: { message?: unknown };
    };
    if (parsed.ok === false && typeof parsed.error?.message === 'string' && parsed.error.message) {
      return parsed.error.message;
    }
  } catch {
    /* non-JSON stderr falls back to the last line */
  }
  return null;
}
