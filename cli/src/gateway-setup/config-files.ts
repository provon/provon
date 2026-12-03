import { access, chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { SETUP_KEY_PLACEHOLDER } from './gateway-endpoints.js';

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function readFileOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

type JsonObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is JsonObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export function deepMerge(base: JsonObject, patch: JsonObject): JsonObject {
  const out: JsonObject = { ...base };
  for (const [key, patchValue] of Object.entries(patch)) {
    const baseValue = out[key];
    if (isPlainObject(baseValue) && isPlainObject(patchValue)) {
      out[key] = deepMerge(baseValue, patchValue);
    } else {
      out[key] = patchValue;
    }
  }
  return out;
}

/**
 * Parse, deep-merge, and re-serialize a JSON object file. A missing or empty
 * file becomes the pretty-printed patch. These agent settings files are
 * machine-managed, so deterministic two-space serialization is preferred over
 * preserving hand formatting.
 */
export function mergeJson(current: string | null, patch: JsonObject): string {
  let raw: JsonObject = {};
  if (current && current.trim()) {
    const parsed: unknown = JSON.parse(current);
    if (!isPlainObject(parsed)) {
      throw new Error('existing file is not a JSON object');
    }
    raw = parsed;
  }
  return `${JSON.stringify(deepMerge(raw, patch), null, 2)}\n`;
}

/** smol-toml round trip: comments in an existing config.toml are not preserved. */
export function mergeToml(current: string | null, patch: JsonObject): string {
  let parsed: JsonObject = {};
  if (current && current.trim()) {
    const value = parseToml(current) as unknown;
    if (!isPlainObject(value)) {
      throw new Error('existing file is not a TOML document');
    }
    parsed = value;
  }
  return `${stringifyToml(deepMerge(parsed, patch))}\n`;
}

/** js-yaml-style round trip via `yaml`: comments in an existing YAML file are not preserved. */
export function mergeYaml(current: string | null, patch: JsonObject): string {
  let parsed: JsonObject = {};
  if (current && current.trim()) {
    const value = parseYaml(current) as unknown;
    if (value === undefined || value === null) {
      parsed = {};
    } else if (isPlainObject(value)) {
      parsed = value;
    } else {
      throw new Error('existing file is not a YAML mapping');
    }
  }
  return stringifyYaml(deepMerge(parsed, patch), { lineWidth: 120 });
}

export const MANAGED_BLOCK_START = '# >>> provon gateway setup >>>';
export const MANAGED_BLOCK_END = '# <<< provon gateway setup <<<';
const MANAGED_SENTENCE = '# Managed by `provon setup gateway` — safe to remove this block.';

/** Insert or replace the marker-fenced shell block; user rc content outside the block is untouched. */
export function upsertManagedBlock(current: string | null, body: string): string {
  const block = `${MANAGED_BLOCK_START}\n${MANAGED_SENTENCE}\n${body}\n${MANAGED_BLOCK_END}`;
  const existing = current ?? '';
  const start = existing.indexOf(MANAGED_BLOCK_START);
  const end = existing.indexOf(MANAGED_BLOCK_END);
  if (start !== -1 && end !== -1 && end > start) {
    const before = existing.slice(0, start);
    const after = existing.slice(end + MANAGED_BLOCK_END.length);
    return `${before}${block}${after}`;
  }
  if (existing.length === 0) return `${block}\n`;
  const prefix = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  return `${existing}${prefix}${block}\n`;
}

export function shellQuote(value: string): string {
  return `'${value.split("'").join("'\\''")}'`;
}

/** Pick the shell rc file agents' environment exports land in. */
export function detectShellRc(
  home: string,
  env: Record<string, string | undefined>,
  override?: string,
): string {
  if (override?.trim()) return override;
  const shell = env['SHELL'] ?? '';
  if (shell.includes('fish')) {
    const xdg = env['XDG_CONFIG_HOME'];
    const base = xdg && isAbsolute(xdg) ? xdg : join(home, '.config');
    return join(base, 'fish', 'config.fish');
  }
  if (shell.includes('zsh')) {
    const zdot = env['ZDOTDIR'];
    return join(zdot && zdot.trim() ? zdot : home, '.zshrc');
  }
  if (shell.includes('bash')) {
    return join(home, process.platform === 'darwin' ? '.bash_profile' : '.bashrc');
  }
  return join(home, '.profile');
}

export async function ensureMode(path: string, mode: number): Promise<void> {
  try {
    await chmod(path, mode);
  } catch {
    // Best effort: some filesystems reject chmod; the write still succeeds.
  }
}

/** Copy the current file aside before overwriting it. Secret-bearing backups inherit the tight mode. */
export async function backupFile(path: string, mode?: number): Promise<string> {
  const backupPath = `${path}.bak`;
  if (mode !== undefined) {
    await ensureMode(backupPath, mode);
    await writeFile(backupPath, await readFile(path, 'utf8'), { mode });
  } else {
    await copyFile(path, backupPath);
  }
  return backupPath;
}

export async function writeConfigFile(path: string, content: string, mode?: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  if (mode !== undefined) {
    // writeFile applies mode only on create, so tighten a pre-existing file first.
    await ensureMode(path, mode);
  }
  await writeFile(path, content, mode === undefined ? 'utf8' : { mode });
}

/** Keep a Provon key recognizable when scanning files for a key to reuse. */
export const PROVON_KEY_PATTERN = /sk_provon_[A-Za-z0-9]+/g;

export function maskSecret(secret: string): string {
  if (!secret) return secret;
  if (secret.length <= 8) return '••••';
  return `${secret.slice(0, 4)}••••${secret.slice(-4)}`;
}

/** Replace every occurrence of each secret plus any recognizable Provon key, for JSON output. */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  let masked = text;
  for (const secret of secrets) {
    if (secret && secret !== SETUP_KEY_PLACEHOLDER) {
      masked = masked.split(secret).join(maskSecret(secret));
    }
  }
  return masked.replace(PROVON_KEY_PATTERN, (key) =>
    key === SETUP_KEY_PLACEHOLDER ? key : maskSecret(key),
  );
}
