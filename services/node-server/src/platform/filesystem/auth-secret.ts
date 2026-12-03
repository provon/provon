import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SECRETS_DIR_NAME = 'secrets';
const RUNTIME_AUTH_SECRET_FILENAME = 'runtime-auth-secret';

export interface ResolveAuthSecretOptions {
  readonly development: boolean;
  readonly env: Record<string, string | undefined>;
  readonly runtimeDataDir: string;
}

export function resolveConfiguredAuthSecret(
  env: Record<string, string | undefined>,
): string | null {
  return optionalString(env.PROVON_AUTH_SECRET) ?? null;
}

function optionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export async function resolveAuthSecret(options: ResolveAuthSecretOptions): Promise<string> {
  const configured = resolveConfiguredAuthSecret(options.env);
  if (configured) return configured;

  if (!canCreateRuntimeAuthSecret(options)) throw missingAuthSecretError();
  return readOrCreateRuntimeAuthSecret(options.runtimeDataDir);
}

function canCreateRuntimeAuthSecret(options: ResolveAuthSecretOptions): boolean {
  return options.development || options.env.NODE_ENV === 'development';
}

async function readOrCreateRuntimeAuthSecret(runtimeDataDir: string): Promise<string> {
  const secretsDir = join(runtimeDataDir, SECRETS_DIR_NAME);
  const secretPath = join(secretsDir, RUNTIME_AUTH_SECRET_FILENAME);

  const existing = await readRuntimeAuthSecret(secretPath);
  if (existing) return existing;

  const secret = randomBytes(32).toString('base64url');
  await mkdir(secretsDir, { recursive: true, mode: 0o700 });

  try {
    await writeFile(secretPath, secret, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return secret;
  } catch (error) {
    if (!isFileAlreadyExistsError(error)) throw error;
    const concurrent = await readRuntimeAuthSecret(secretPath);
    if (concurrent) return concurrent;
    throw new Error(`Provon runtime auth secret file is empty: ${secretPath}`);
  }
}

async function readRuntimeAuthSecret(path: string): Promise<string | null> {
  try {
    const value = await readFile(path, 'utf8');
    const secret = value.trim();
    return secret.length > 0 ? secret : null;
  } catch (error) {
    if (isFileNotFoundError(error)) return null;
    throw error;
  }
}

function missingAuthSecretError(): Error {
  return new Error(
    'Provon node runtime configuration is invalid: Missing required config: PROVON_AUTH_SECRET',
  );
}

function isFileNotFoundError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isFileAlreadyExistsError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST';
}
