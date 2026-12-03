#!/usr/bin/env node
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { pnpmInvocation } from '../tooling/pnpm.js';
import { repositoryRoot } from '../tooling/repository.js';

const rootDir = repositoryRoot;
const pnpm = pnpmInvocation(rootDir);
const env = { ...process.env };
const children = new Set<ChildProcess>();
let shuttingDown = false;

loadEnvLocal();
normalizeRootRelativeEnv();

function log(message: string): void {
  process.stderr.write(`[pnpm dev] ${message}\n`);
}

function loadEnvLocal(): void {
  const envFile = resolve(rootDir, '.env.local');
  if (!existsSync(envFile)) return;

  const contents = readFileSync(envFile, 'utf8');
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const separator = line.indexOf('=');
    if (separator <= 0) continue;

    const key = line.slice(0, separator).trim();
    const value = unquoteEnvValue(line.slice(separator + 1).trim());
    if (env[key] === undefined) env[key] = value;
  }
}

function unquoteEnvValue(value: string): string {
  if (value.length < 2) return value;
  const quote = value[0];
  if ((quote !== '"' && quote !== "'") || value.at(-1) !== quote) return value;
  return value.slice(1, -1);
}

function normalizeRootRelativeEnv(): void {
  env.PROVON_META_DB_URL = normalizeUrlPath(env.PROVON_META_DB_URL, 'libsql:');
  env.PROVON_METERING_DB_URL = normalizeUrlPath(env.PROVON_METERING_DB_URL, 'libsql:');
  env.PROVON_TELEMETRY_DB_URL = normalizeUrlPath(env.PROVON_TELEMETRY_DB_URL, 'duckdb:');
  env.PROVON_BLOBS_DIR = normalizePath(env.PROVON_BLOBS_DIR);
}

function normalizeUrlPath(value: string | undefined, scheme: string): string | undefined {
  if (!value?.startsWith(scheme)) return value;

  const path = value.slice(scheme.length);
  if (!path || isAbsolute(path) || path.includes('://')) return value;
  return `${scheme}${resolve(rootDir, path)}`;
}

function normalizePath(value: string | undefined): string | undefined {
  if (!value || isAbsolute(value)) return value;
  return resolve(rootDir, value);
}

function spawnScript(label: string, script: string, args: readonly string[]): void {
  log(`starting ${label}`);
  const child = spawn(pnpm.command, [...pnpm.argsPrefix, 'exec', 'tsx', script, ...args], {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });

  children.add(child);
  child.once('exit', (code, signal) => {
    children.delete(child);
    if (shuttingDown) return;

    log(`${label} exited with ${signal ?? code}`);
    void shutdown(code === 0 ? 0 : (code ?? 1));
  });
  child.once('error', (error) => {
    children.delete(child);
    if (!shuttingDown) log(`${label} failed: ${error.message}`);
    void shutdown(1);
  });
}

function devArgs(): string[] {
  const args = process.argv.slice(2);
  return args[0] === '--' ? args.slice(1) : args;
}

async function shutdown(exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log('shutting down');

  await Promise.all(
    [...children].map(
      (child) =>
        new Promise<void>((resolvePromise) => {
          const timeout = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          }, 3_000);

          child.once('exit', () => {
            clearTimeout(timeout);
            resolvePromise();
          });
          child.kill('SIGTERM');
        }),
    ),
  );

  process.exit(exitCode);
}

process.once('SIGINT', () => void shutdown(0));
process.once('SIGTERM', () => void shutdown(0));

spawnScript(
  'Provon local server',
  resolve(rootDir, 'scripts/development/node-server-watch.ts'),
  devArgs(),
);
