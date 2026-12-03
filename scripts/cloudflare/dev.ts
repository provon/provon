import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { pnpmCommandLine, pnpmInvocation } from '../tooling/pnpm.js';
import { repositoryRoot } from '../tooling/repository.js';
import { workerValidationTargets } from './lib/validation-targets.js';
import { materializeWorkerConfigs } from './lib/local-config.js';

const repoRoot = repositoryRoot;
const devVarsPath = resolve(repoRoot, '.dev.vars');
const pnpm = pnpmInvocation(repoRoot);
const devPort = process.env.WORKER_DEV_PORT ?? '8787';
const workerSecretEnvNames = ['PROVON_AUTH_SECRET', 'PROVON_BASIN_SQL_TOKEN'];
const configs = workerValidationTargets.map((target) => target.localConfig);

const missingConfigs = configs.filter((path) => !existsSync(resolve(repoRoot, path)));
if (missingConfigs.length > 0) {
  console.error('Missing local Cloudflare Wrangler config files:');
  for (const config of missingConfigs) console.error(`  - ${config}`);
  console.error('\nCreate them from the tracked examples, then replace resource IDs:');
  for (const target of workerValidationTargets) {
    if (missingConfigs.includes(target.localConfig)) {
      console.error(`  cp ${target.exampleConfig} ${target.localConfig}`);
    }
  }
  process.exit(1);
}

const childEnv = { ...process.env };
const localDevVars = loadLocalDevVars();

if (localDevVars.size === 0) {
  console.warn(
    'Warning: .dev.vars was not found. Wrangler dev will need local PROVON_AUTH_SECRET and PROVON_BASIN_SQL_TOKEN values.',
  );
  console.warn('Create it with: cp .dev.vars.example .dev.vars');
}

localDevVars.set(
  'PROVON_WORKBENCH_ORIGINS',
  process.env.PROVON_WORKBENCH_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173',
);
localDevVars.set('PROVON_AUTH_COOKIE_DOMAIN', process.env.PROVON_AUTH_COOKIE_DOMAIN ?? '');
const wranglerConfigs = materializeWorkerConfigs({
  repoRoot,
  configs,
  vars: localDevVars,
});

const args = ['exec', 'wrangler', 'dev'];
args.push('--port', devPort);
for (const config of wranglerConfigs.paths) args.push('--config', config);

console.log(`$ ${pnpmCommandLine(repoRoot, args)}`);
const child = spawn(pnpm.command, [...pnpm.argsPrefix, ...args], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: childEnv,
});
let shuttingDown = false;

child.on('exit', (code, signal) => {
  wranglerConfigs.cleanup();
  process.exit(signal ? exitCodeForSignal(signal) : (code ?? 0));
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('exit', () => {
  wranglerConfigs.cleanup();
});

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  child.kill(signal);
  setTimeout(() => {
    wranglerConfigs.cleanup();
    process.exit(exitCodeForSignal(signal));
  }, 5_000).unref();
}

function loadLocalDevVars(): Map<string, string> {
  const values = new Map<string, string>();

  if (existsSync(devVarsPath)) {
    for (const [key, value] of parseDotEnv(readFileSync(devVarsPath, 'utf8'))) {
      values.set(key, value);
    }
  }

  for (const key of workerSecretEnvNames) {
    const value = process.env[key];
    if (typeof value === 'string' && value.trim().length > 0) values.set(key, value);
  }

  return values;
}

function parseDotEnv(contents: string): Array<[string, string]> {
  const values: Array<[string, string]> = [];

  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const equalsAt = line.indexOf('=');
    if (equalsAt <= 0) continue;

    const key = line.slice(0, equalsAt).trim();
    const value = unquote(line.slice(equalsAt + 1).trim());
    values.push([key, value]);
  }

  return values;
}

function unquote(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

function exitCodeForSignal(signal: NodeJS.Signals): number {
  if (signal === 'SIGINT') return 130;
  if (signal === 'SIGTERM') return 143;
  return 1;
}
