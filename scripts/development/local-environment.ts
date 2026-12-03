import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

export function applyLocalDevelopmentEnvironment(
  rootDir: string,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, NODE_ENV: 'development' };
  const envFile = resolve(rootDir, '.env.local');
  if (existsSync(envFile)) {
    for (const rawLine of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const separator = line.indexOf('=');
      if (separator <= 0) continue;
      const key = line.slice(0, separator).trim();
      const value = unquoteEnvValue(line.slice(separator + 1).trim());
      if (env[key] === undefined) env[key] = value;
    }
  }
  return normalizeLocalDevelopmentEnvironment(rootDir, env);
}

export function normalizeLocalDevelopmentEnvironment(
  rootDir: string,
  source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return {
    ...source,
    PROVON_META_DB_URL: normalizeUrlPath(rootDir, source.PROVON_META_DB_URL, 'libsql:'),
    PROVON_METERING_DB_URL: normalizeUrlPath(rootDir, source.PROVON_METERING_DB_URL, 'libsql:'),
    PROVON_JOBS_DB_URL: normalizeUrlPath(rootDir, source.PROVON_JOBS_DB_URL, 'libsql:'),
    PROVON_GATEWAY_DB_URL: normalizeUrlPath(rootDir, source.PROVON_GATEWAY_DB_URL, 'libsql:'),
    PROVON_TELEMETRY_DB_URL: normalizeUrlPath(rootDir, source.PROVON_TELEMETRY_DB_URL, 'duckdb:'),
    PROVON_BLOBS_DIR: normalizePath(rootDir, source.PROVON_BLOBS_DIR),
  };
}

function unquoteEnvValue(value: string): string {
  if (value.length < 2) return value;
  const quote = value[0];
  return (quote === '"' || quote === "'") && value.at(-1) === quote ? value.slice(1, -1) : value;
}

function normalizeUrlPath(
  rootDir: string,
  value: string | undefined,
  scheme: string,
): string | undefined {
  if (!value?.startsWith(scheme)) return value;
  const path = value.slice(scheme.length);
  if (!path || isAbsolute(path) || path.includes('://')) return value;
  return `${scheme}${resolve(rootDir, path)}`;
}

function normalizePath(rootDir: string, value: string | undefined): string | undefined {
  if (!value || isAbsolute(value)) return value;
  return resolve(rootDir, value);
}
