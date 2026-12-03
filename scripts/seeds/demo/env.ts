import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve, isAbsolute } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import type { TelemetryDbConfig } from '@provon/telemetry-store/config';
import { resolveAuthSecret } from '../../../services/node-server/src/platform/filesystem/auth-secret.js';
import { loadServerConfig } from '../../../services/node-server/src/config/environment.js';
import { repositoryRoot } from '../../tooling/repository.js';

export interface SeedDatabaseTarget {
  url: string;
  authToken?: string;
}

export interface SeedDatabaseTargets {
  meta: SeedDatabaseTarget;
  metering: SeedDatabaseTarget;
}

export function getSeedDatabaseTargets(): SeedDatabaseTargets {
  const config = loadServerConfig(process.env);
  return {
    meta: config.metaDb,
    metering: config.meteringDb,
  };
}

export function createClientForTarget(target: SeedDatabaseTarget): Client {
  return createClient(
    target.authToken ? { url: target.url, authToken: target.authToken } : { url: target.url },
  );
}

export function getDuckDBConfig(): TelemetryDbConfig {
  return loadServerConfig(process.env).telemetryBackend;
}

export function seedAnchorMs(): number {
  const explicitAnchor = process.env.PROVON_SEED_ANCHOR_MS?.trim();
  if (explicitAnchor) {
    const parsed = Number(explicitAnchor);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

export async function resolveSeedCredentialSecretKey(): Promise<string> {
  const config = loadServerConfig(process.env);
  return resolveAuthSecret({
    development: true,
    env: process.env,
    runtimeDataDir: resolve(dirname(config.blobStorage.filesystemPath)),
  });
}

export async function ensureFileDatabaseDirectories(targets: SeedDatabaseTargets): Promise<void> {
  await Promise.all(
    Object.values(targets).map(async ({ url }) => {
      if (!url.startsWith('file:')) return;
      await mkdir(dirname(url.slice('file:'.length)), { recursive: true });
    }),
  );
}

export function loadEnvLocal() {
  const rootDir = repositoryRoot;
  const envFile = resolve(rootDir, '.env.local');
  if (!existsSync(envFile)) return;

  const contents = readFileSync(envFile, 'utf8');
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const separator = line.indexOf('=');
    if (separator <= 0) continue;

    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    let unquoted =
      value.length >= 2 &&
      (value.startsWith('"') || value.startsWith("'")) &&
      value.endsWith(value[0]!)
        ? value.slice(1, -1)
        : value;

    if (
      ['PROVON_META_DB_URL', 'PROVON_METERING_DB_URL'].includes(key) &&
      unquoted.startsWith('libsql:')
    ) {
      const p = unquoted.slice('libsql:'.length);
      if (p && !isAbsolute(p) && !p.includes('://')) {
        unquoted = `libsql:${resolve(rootDir, p)}`;
      }
    } else if (key === 'PROVON_TELEMETRY_DB_URL' && unquoted.startsWith('duckdb:')) {
      const p = unquoted.slice('duckdb:'.length);
      if (p && !isAbsolute(p) && !p.includes('://')) {
        unquoted = `duckdb:${resolve(rootDir, p)}`;
      }
    } else if (key === 'PROVON_BLOBS_DIR' && unquoted && !isAbsolute(unquoted)) {
      unquoted = resolve(rootDir, unquoted);
    }

    if (process.env[key] === undefined) process.env[key] = unquoted;
  }
}
