#!/usr/bin/env node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { loadEnvLocal } from './env.js';
import { resetLocalDemoDatabases, seedDemoData } from './local.js';
import { seedOnlineDemo, type OnlineSeedOptions } from './online.js';

/**
 * Single entry point for demo data construction.
 *
 * `--target local` (default) writes the configured local databases.
 * `--target online` stages the exact same dataset and projects it into the
 * guarded demo D1 database plus the demo OTLP endpoint. There is no second
 * fixture definition.
 */

type SeedTarget = 'local' | 'online';

interface SeedCliOptions {
  target: SeedTarget;
  reset: boolean;
  ifEmpty: boolean;
  skipTelemetry: boolean;
  dryRun: boolean;
  anchorMs?: number;
  traceIdsFile?: string;
  preview: boolean;
  sample?: number;
}

function parseSeedOptions(argv: readonly string[]): SeedCliOptions {
  const options: SeedCliOptions = {
    target: 'local',
    reset: false,
    ifEmpty: false,
    skipTelemetry: false,
    dryRun: false,
    preview: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    switch (argument) {
      case '--target': {
        const value = argv[++index];
        if (value !== 'local' && value !== 'online') {
          throw new Error('--target requires `local` or `online`');
        }
        options.target = value;
        break;
      }
      case '--reset':
        options.reset = true;
        break;
      case '--if-empty':
        options.ifEmpty = true;
        break;
      case '--skip-telemetry':
        options.skipTelemetry = true;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--preview':
        options.preview = true;
        break;
      case '--anchor':
        options.anchorMs = positiveInteger(argv[++index], '--anchor');
        break;
      case '--sample':
        options.sample = positiveInteger(argv[++index], '--sample');
        break;
      case '--trace-ids-file':
        options.traceIdsFile = requiredValue(argv[++index], '--trace-ids-file');
        break;
      default:
        throw new Error(`Unknown seed option: ${argument}`);
    }
  }

  if (options.target === 'local') {
    const onlineOnly = [
      ['--if-empty', options.ifEmpty],
      ['--skip-telemetry', options.skipTelemetry],
      ['--dry-run', options.dryRun],
      ['--preview', options.preview],
      ['--sample', options.sample !== undefined],
      ['--trace-ids-file', options.traceIdsFile !== undefined],
    ].filter(([, used]) => used);
    if (onlineOnly.length > 0) {
      throw new Error(
        `${onlineOnly.map(([flag]) => flag).join(', ')} only apply to --target online`,
      );
    }
  }

  return options;
}

function positiveInteger(value: string | undefined, flag: string): number {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${flag} requires a positive integer`);
  }
  return parsed;
}

function requiredValue(value: string | undefined, flag: string): string {
  if (!value) throw new Error(`${flag} requires a value`);
  return value;
}

function readTraceIds(file: string): string[] {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== 'string')) {
    throw new Error('--trace-ids-file must contain a JSON array of trace IDs');
  }
  return parsed;
}

async function runLocal(options: SeedCliOptions): Promise<void> {
  loadEnvLocal();
  if (options.anchorMs !== undefined) {
    process.env.PROVON_SEED_ANCHOR_MS = String(options.anchorMs);
  }
  if (options.reset) {
    const removed = resetLocalDemoDatabases();
    console.log(
      removed.length === 0
        ? 'No local seed database files to remove.'
        : `Removed local seed database files: ${removed.join(', ')}`,
    );
  }
  const result = await seedDemoData();
  console.log(
    `Seeded demo data into metadata ${result.metaDb}, metering ${result.meteringDb}, and telemetry ${result.telemetryDb} for ${result.orgId}/${result.projectId}: ${result.reports} reports, ${result.runs} runs, ${result.spans} spans, ${result.logs} logs, ${result.metrics} metrics, ${result.evaluation.evaluationRuns} evaluation runs, ${result.evaluation.judgements} judgements, ${result.capabilities} capabilities, ${result.gatewayUsageLimits.policies} gateway usage control policies, ${result.findings.findings} findings (${result.findings.unreviewed} unreviewed, ${result.findings.confirmed} confirmed, ${result.findings.dismissed} dismissed), ${result.findings.workItems} finding work items, ${result.checkRules} check rules, ${result.modelPricing.definitions} model pricing definitions, ${result.modelPricing.tiers} model pricing tiers, ${result.modelPricing.prices} model pricing prices, ${result.gatewayProviderKeys.keys} provider keys, ${result.gatewayProviderKeys.credentials} provider credentials, ${result.gatewayProviderKeys.modelBindings} provider key model bindings, ${result.mcp.servers} MCP servers, ${result.mcp.credentials} MCP credentials, ${result.mcp.credentialAuditEvents} MCP credential audit events, ${result.mcp.tools} MCP tools (${result.mcp.publishedTools} published), ${result.mcp.policies} MCP policies, ${result.playground.playgrounds} playgrounds, ${result.playground.runs} playground agents, ${result.playground.executions} agent executions, ${result.playground.events} agent execution events, ${result.tasks.runners} task runners, ${result.tasks.tasks} tasks, ${result.tasks.runs} task runs, ${result.tasks.messages} task messages, ${result.tasks.comments} task comments, ${result.tasks.questions} task questions. Demo account ${result.testAccount.email}/${result.testAccount.password} bound to ${result.testAccount.projectId} as ${result.testAccount.role}.`,
  );
  console.log(`Demo API key ${result.apiKey.secretKey}`);
}

async function runOnline(options: SeedCliOptions): Promise<void> {
  const online: OnlineSeedOptions = {
    ifEmpty: options.ifEmpty,
    skipTelemetry: options.skipTelemetry,
    dryRun: options.dryRun,
    anchorMs: options.anchorMs ?? Date.now(),
    preview: options.preview,
    ...(options.sample !== undefined ? { sample: options.sample } : {}),
    ...(options.traceIdsFile ? { traceIds: readTraceIds(options.traceIdsFile) } : {}),
  };
  const result = await seedOnlineDemo(online);
  console.log(JSON.stringify(result, null, 2));
}

function printUsage(): void {
  console.log(`Usage: tsx scripts/seeds/demo/seed.ts [options]

Targets:
  (default)            Seed the configured local metadata, metering, and telemetry databases.
  --target online      Stage the same workspace and project it into the guarded demo D1.

Options:
  --reset              Local: delete the configured local demo databases before seeding.
                       Online: accepted for symmetry; online seeding always replaces demo metadata.
  --anchor <ms>        Fixed seed reference time (epoch milliseconds).
  --if-empty           Online: skip when a demo project already exists (release bootstrap).
  --skip-telemetry     Online: do not upload demo traces through OTLP.
  --dry-run            Online: build the staged databases and SQL without writing to remote D1.
  --preview            Online: upload a small trace sample instead of the curated set.
  --sample <n>         Online: trace count for --preview (default 12).
  --trace-ids-file <f> Online: JSON array of trace IDs to upload instead of the curated set.
  --help               Show this help.`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    printUsage();
    return;
  }
  const options = parseSeedOptions(argv);
  if (options.target === 'local') {
    await runLocal(options);
    return;
  }
  await runOnline(options);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exitCode = 1;
  });
}
