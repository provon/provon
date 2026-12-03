import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { pnpmCommandLine, pnpmInvocation } from '../tooling/pnpm.js';
import { repositoryRoot } from '../tooling/repository.js';
import { localWorkerConfigIssues } from './lib/config-checks.js';
import { workerConfigTargets } from './lib/validation-targets.js';

const repoRoot = repositoryRoot;
const args = new Set(process.argv.slice(2));
const pnpm = pnpmInvocation(repoRoot);

if (args.has('--help')) {
  console.log(`Usage: pnpm exec tsx scripts/cloudflare/validate.ts [--preflight|--runtime] [--local-configs]

Runs the CI-safe Cloudflare Worker validation chain:
  - runtime-agnostic packages in the Workers test environment
  - @provon/cloudflare typecheck
  - @provon/cloudflare package tests
  - Wrangler dry-runs and gzip size budgets using tracked example configs

Options:
  --preflight       Run type, bundle, configuration, and package-boundary checks.
  --runtime         Run Node and workerd runtime tests.
  --local-configs   Also dry-run local untracked wrangler.*.toml configs.
`);
  process.exit(0);
}

if (args.has('--preflight') && args.has('--runtime')) {
  console.error('Choose either --preflight or --runtime, not both.');
  process.exit(1);
}

const validateLocalConfigs =
  args.has('--local-configs') || process.env.WORKER_VALIDATE_LOCAL_CONFIGS === '1';
const runPreflight = !args.has('--runtime');
const runRuntime = !args.has('--preflight');

if (validateLocalConfigs && runPreflight) {
  assertLocalConfigsAligned();
}

// Domain packages that already ship a vitest.workers.config (declared explicitly; no
// dead filter for a package without the script). Gateway has no native test:workers
// script yet and is intentionally omitted.
const domainWorkerPackages: ReadonlyArray<{ name: string; label: string }> = [
  { name: '@provon/telemetry-schema', label: 'Telemetry schema Workers isolate tests' },
  {
    name: '@provon/tenancy',
    label: 'Tenancy workspace identity mint/derive Workers isolate tests',
  },
  { name: '@provon/auth', label: 'Auth user identity Workers isolate tests' },
  {
    name: '@provon/observability',
    label: 'Observability dashboard/blob identity Workers isolate tests',
  },
  { name: '@provon/diagnostics', label: 'Diagnostics business identity Workers isolate tests' },
  { name: '@provon/mcp', label: 'MCP tool/credential identity Workers isolate tests' },
  { name: '@provon/metering-store', label: 'Metering fact identity Workers isolate tests' },
  { name: '@provon/model-pricing', label: 'Model pricing identity Workers isolate tests' },
  { name: '@provon/playground', label: 'Playground identity Workers isolate tests' },
];

const runtimeSteps = [
  ...domainWorkerPackages.map((pkg) => ({
    name: pkg.label,
    command: ['--filter', pkg.name, 'test:workers'] as readonly string[],
  })),
  {
    name: 'Cloudflare Worker package tests (incl. telemetry writer workerd probe)',
    command: ['--filter', '@provon/cloudflare', 'test'],
  },
];
const preflightSteps = [
  {
    name: 'Cloudflare Worker package typecheck',
    command: ['--filter', '@provon/cloudflare', 'typecheck'],
  },
  {
    name: 'Cloudflare Worker entry dry-runs and size budgets',
    command: ['size:worker'],
  },
];

const steps = [...(runRuntime ? runtimeSteps : []), ...(runPreflight ? preflightSteps : [])];
for (const step of steps) {
  runPnpmStep(step.name, step.command);
}

if (validateLocalConfigs && runPreflight) {
  runLocalConfigDryRuns();
}

console.log('\nCloudflare Worker validation completed.');

function runPnpmStep(name: string, command: readonly string[]): void {
  console.log(`\n[worker validation] ${name}`);
  console.log(`$ ${pnpmCommandLine(repoRoot, command)}`);
  const result = spawnSync(pnpm.command, [...pnpm.argsPrefix, ...command], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
  });
  exitOnFailure(result, name);
}

function runLocalConfigDryRuns(): void {
  console.log('\n[worker validation] local Wrangler config dry-runs');
  assertLocalConfigsAligned();

  for (const target of workerConfigTargets) {
    const command = ['exec', 'wrangler', 'deploy', '--dry-run', '--config', target.localConfig];
    console.log(`\n[worker validation] ${target.name} local config dry-run`);
    console.log(`$ ${pnpmCommandLine(repoRoot, command)}`);
    const result = spawnSync(pnpm.command, [...pnpm.argsPrefix, ...command], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: process.env,
    });
    exitOnFailure(result, `${target.name} local config dry-run`);
  }
}

function assertLocalConfigsAligned(): void {
  const configIssues = localWorkerConfigIssues(repoRoot);
  if (configIssues.length > 0) {
    console.error('Local Cloudflare Wrangler configs are not aligned with the tracked examples:');
    for (const issue of configIssues) console.error(`  - ${issue}`);
    console.error('\nRefresh local configs from services/cloudflare/wrangler.*.example.toml.');
    process.exit(1);
  }
}

function exitOnFailure(result: SpawnSyncReturns<Buffer>, name: string): void {
  if (result.status === 0) return;
  if (result.error) {
    console.error(`\n${name} failed to start: ${result.error.message}`);
    process.exit(1);
  }
  if (result.signal) {
    console.error(`\n${name} was terminated by ${result.signal}.`);
  } else {
    console.error(`\n${name} failed with exit code ${result.status ?? 1}.`);
  }
  process.exit(result.status ?? 1);
}
