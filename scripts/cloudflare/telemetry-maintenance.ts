#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { repositoryRoot } from '../tooling/repository.js';

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');

const blobBucket = env('PROVON_BLOB_BUCKET_NAME', 'provon-demo-blobs');
const telemetryBucket = env('PROVON_BASIN_SQL_BUCKET', 'provon-demo-telemetry');
const stagingTtlDays = positiveInt(env('PROVON_OTLP_STAGING_TTL_DAYS', '7'), 7);
const gatewayTelemetryStagingTtlDays = positiveInt(
  env('PROVON_GATEWAY_TELEMETRY_STAGING_TTL_DAYS', '7'),
  7,
);
const minimumIdempotencySnapshotDays = 15;
const snapshotOlderThanDays = positiveInt(
  env('PROVON_BASIN_CATALOG_SNAPSHOT_EXPIRATION_DAYS', String(minimumIdempotencySnapshotDays)),
  minimumIdempotencySnapshotDays,
);
if (snapshotOlderThanDays < minimumIdempotencySnapshotDays) {
  throw new Error(
    `PROVON_BASIN_CATALOG_SNAPSHOT_EXPIRATION_DAYS must be at least ${minimumIdempotencySnapshotDays} to preserve append idempotency across the Cloudflare Queue replay window`,
  );
}
const snapshotRetainLast = positiveInt(env('PROVON_BASIN_CATALOG_RETAIN_LAST_SNAPSHOTS', '10'), 10);
const compactionTargetSize = allowedInt(
  env('PROVON_BASIN_CATALOG_COMPACTION_TARGET_SIZE_MB', '64'),
  'PROVON_BASIN_CATALOG_COMPACTION_TARGET_SIZE_MB',
  [64, 128, 256, 512],
);
// The --token upserted into Basin Catalog is the Iceberg REST credential the warehouse
// runtime presents to the catalog URI; it must match PROVON_BASIN_CATALOG_TOKEN exactly.
const catalogToken = optionalEnv('PROVON_BASIN_CATALOG_TOKEN');
const otlpStagingLifecycleRuleName = 'provon-demo-otlp-staging-ttl';
const gatewayTelemetryStagingLifecycleRuleName = 'provon-demo-gateway-telemetry-staging-ttl';

interface MaintenanceStep {
  name: string;
  command: string;
  args: string[];
  shouldSkip?: () => Promise<boolean>;
  requiresCatalogToken?: boolean;
  redactArgs?: ReadonlySet<string>;
}

const commands: MaintenanceStep[] = [
  {
    name: 'otlp-staging lifecycle',
    command: 'pnpm',
    args: [
      'exec',
      'wrangler',
      'r2',
      'bucket',
      'lifecycle',
      'add',
      blobBucket,
      '--name',
      otlpStagingLifecycleRuleName,
      '--prefix',
      'otlp-staging/',
      '--expire-days',
      String(stagingTtlDays),
    ],
    shouldSkip: async () => lifecycleRuleExists(blobBucket, otlpStagingLifecycleRuleName),
  },
  {
    name: 'gateway-telemetry-staging lifecycle',
    command: 'pnpm',
    args: [
      'exec',
      'wrangler',
      'r2',
      'bucket',
      'lifecycle',
      'add',
      blobBucket,
      '--name',
      gatewayTelemetryStagingLifecycleRuleName,
      '--prefix',
      'gateway-telemetry-staging/',
      '--expire-days',
      String(gatewayTelemetryStagingTtlDays),
    ],
    shouldSkip: async () =>
      lifecycleRuleExists(blobBucket, gatewayTelemetryStagingLifecycleRuleName),
  },
  {
    name: 'Basin Catalog snapshot expiration',
    command: 'pnpm',
    args: [
      'exec',
      'wrangler',
      'basin',
      'catalog',
      'snapshot-expiration',
      'enable',
      telemetryBucket,
      '--older-than-days',
      String(snapshotOlderThanDays),
      '--retain-last',
      String(snapshotRetainLast),
      '--token',
      catalogToken ?? '<PROVON_BASIN_CATALOG_TOKEN>',
    ],
    requiresCatalogToken: true,
    redactArgs: new Set(['--token']),
  },
  {
    name: 'Basin Catalog compaction',
    command: 'pnpm',
    args: [
      'exec',
      'wrangler',
      'basin',
      'catalog',
      'compaction',
      'enable',
      telemetryBucket,
      '--target-size',
      String(compactionTargetSize),
      '--token',
      catalogToken ?? '<PROVON_BASIN_CATALOG_TOKEN>',
    ],
    requiresCatalogToken: true,
    redactArgs: new Set(['--token']),
  },
];

console.info(
  `[cloudflare-telemetry-maintenance] ${apply ? 'applying' : 'dry run'} Cloudflare maintenance configuration`,
);
if (apply && !catalogToken) {
  throw new Error('PROVON_BASIN_CATALOG_TOKEN is required to enable Basin Catalog maintenance');
}

for (const step of commands) {
  if (apply && step.shouldSkip && (await step.shouldSkip())) {
    console.info(`[cloudflare-telemetry-maintenance] skipping ${step.name}; already configured`);
    continue;
  }
  console.info(formatCommand(step.command, step.args, step.redactArgs));
  if (apply) await run(step.command, step.args);
}

if (!apply) {
  console.info(
    '[cloudflare-telemetry-maintenance] dry run complete; rerun with --apply to execute these commands',
  );
}

function env(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value || fallback;
}

function optionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

function positiveInt(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function allowedInt(value: string, name: string, allowed: readonly number[]): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || !allowed.includes(parsed)) {
    throw new Error(`${name} must be one of: ${allowed.join(', ')}`);
  }
  return parsed;
}

function formatCommand(
  command: string,
  commandArgs: readonly string[],
  redactArgs: ReadonlySet<string> = new Set(),
): string {
  const display: string[] = [];
  let redactNext = false;
  for (const arg of commandArgs) {
    display.push(redactNext ? '<redacted>' : arg);
    redactNext = redactArgs.has(arg);
  }
  return `$ ${[command, ...display].map(shellQuote).join(' ')}`;
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:=@-]+$/.test(value) ? value : JSON.stringify(value);
}

async function run(command: string, commandArgs: readonly string[]): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, commandArgs, {
      stdio: 'inherit',
      cwd: repositoryRoot,
      env: process.env,
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      reject(new Error(`${command} exited with code ${code}`));
    });
  });
}

async function lifecycleRuleExists(bucket: string, ruleName: string): Promise<boolean> {
  const output = await capture('pnpm', [
    'exec',
    'wrangler',
    'r2',
    'bucket',
    'lifecycle',
    'list',
    bucket,
  ]);
  return output.includes(`name:     ${ruleName}`);
}

async function capture(command: string, commandArgs: readonly string[]): Promise<string> {
  return new Promise<string>((resolvePromise, reject) => {
    const child = spawn(command, commandArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: repositoryRoot,
      env: process.env,
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolvePromise(output);
        return;
      }
      reject(new Error(`${command} exited with code ${code}: ${output}`));
    });
  });
}
