#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { pnpmCommandLine, pnpmInvocation } from '../tooling/pnpm.js';
import { repositoryRoot } from '../tooling/repository.js';

const repoRoot = repositoryRoot;
const pnpm = pnpmInvocation(repoRoot);
const options = parseArgs(process.argv.slice(2));
const outputRoot = resolve(repoRoot, options.outputDir);
const runId = timestampId(new Date());
const runDir = resolve(outputRoot, runId);
const latestSummaryPath = resolve(outputRoot, 'latest-summary.json');
const latestReportPath = resolve(outputRoot, 'latest-report.md');
const previousSummary = readPreviousSummary(latestSummaryPath, options.compare);
const baseUrl = `http://127.0.0.1:${options.port}`;
const tempConfigPath = resolve(
  repoRoot,
  `services/cloudflare/wrangler.otel.perf-local.${process.pid}.toml`,
);

interface PerformanceOptions {
  port: number;
  outputDir: string;
  duration: number;
  warmup: number;
  mixedDuration: number;
  mixedWarmup: number;
  mixedConcurrency: number;
  mixedBatch: number;
  pauseMs: number;
  progressMs: number;
  maxPendingJobs: number;
  readyTimeoutMs: number;
  requestTimeoutMs: number;
  coreIterations: number;
  coreDecodeIterations: number;
  coreWarmup: number;
  coreDeepDepth: number;
  skipCore: boolean;
  compare: string;
}

interface RunOptions {
  name?: string;
  displayArgs?: readonly string[];
  env?: NodeJS.ProcessEnv;
  teePath?: string;
}

interface SummaryPaths {
  quickCsv: string;
  mixedCsv: string;
  coreOutput?: string;
}

interface ScenarioRow {
  [key: string]: string | number;
  signal: string;
  batch: number;
  concurrency: number;
  failed: number;
  records_s: number;
  p95_ms: number;
  p99_ms: number;
}

interface PerformanceSummary {
  runId: string;
  startedAt: string;
  baseUrl: string;
  artifacts: {
    runDir: string;
    quickCsv: string;
    mixedCsv: string;
    coreOutput?: string;
  };
  options: {
    duration: number;
    warmup: number;
    mixedDuration: number;
    mixedWarmup: number;
    mixedConcurrency: number;
    mixedBatch: number;
    skipCore: boolean;
  };
  scenarios: Record<string, ScenarioRow>;
}

interface WorkerExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

let workerProcess: ChildProcessByStdio<null, Readable, Readable> | undefined;
let workerExit: WorkerExit | undefined;
const recentWorkerLogs: string[] = [];

try {
  mkdirSync(runDir, { recursive: true });
  console.log(`[worker perf] run ${runId}`);
  console.log(`[worker perf] artifacts ${relative(runDir)}`);

  materializePerfWranglerConfig(tempConfigPath);
  await applyLocalD1Migrations();
  await seedPerfProject();
  await clearAdmissionState();
  await startWorker();
  await smokeOtlpIngest();
  await clearAdmissionState();

  const quickCsv = resolve(runDir, 'otlp-quick.csv');
  await runPnpm(
    [
      'bench:otlp',
      '--',
      '--base-url',
      baseUrl,
      '--matrix=quick',
      '--duration',
      String(options.duration),
      '--warmup',
      String(options.warmup),
      '--pause-ms',
      String(options.pauseMs),
      '--progress-ms',
      String(options.progressMs),
      '--csv',
      quickCsv,
    ],
    { name: 'OTLP quick matrix' },
  );

  const mixedCsv = resolve(runDir, 'otlp-mixed.csv');
  await runPnpm(
    [
      'bench:otlp',
      '--',
      '--base-url',
      baseUrl,
      '--signal',
      'mixed',
      '--duration',
      String(options.mixedDuration),
      '--warmup',
      String(options.mixedWarmup),
      '--concurrency',
      String(options.mixedConcurrency),
      '--batch',
      String(options.mixedBatch),
      '--progress-ms',
      String(options.progressMs),
      '--csv',
      mixedCsv,
    ],
    { name: 'OTLP mixed benchmark' },
  );

  let coreOutput;
  if (!options.skipCore) {
    coreOutput = resolve(runDir, 'telemetry-ingest-core.txt');
    await runPnpm(
      [
        'bench:telemetry-ingest',
        '--',
        '--iterations',
        String(options.coreIterations),
        '--decode-iterations',
        String(options.coreDecodeIterations),
        '--warmup',
        String(options.coreWarmup),
        '--deep-depth',
        String(options.coreDeepDepth),
      ],
      { name: 'telemetry ingest core benchmark', teePath: coreOutput },
    );
  }

  const summary = buildSummary({
    quickCsv,
    mixedCsv,
    ...(coreOutput ? { coreOutput } : {}),
  });
  const report = renderReport(summary, previousSummary);
  const summaryPath = resolve(runDir, 'summary.json');
  const reportPath = resolve(runDir, 'report.md');
  writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(reportPath, report);
  copyFileSync(summaryPath, latestSummaryPath);
  copyFileSync(reportPath, latestReportPath);

  console.log('');
  console.log(report.trimEnd());
  console.log('');
  console.log(`[worker perf] wrote ${relative(reportPath)}`);
  console.log(`[worker perf] latest ${relative(latestReportPath)}`);
} catch (err) {
  console.error(`\n[worker perf] ${err instanceof Error ? err.message : String(err)}`);
  printRecentWorkerLogs();
  process.exitCode = 1;
} finally {
  await stopWorker();
  await clearAdmissionState().catch(() => undefined);
  rmSync(tempConfigPath, { force: true });
}

function parseArgs(args: readonly string[]): PerformanceOptions {
  const values: PerformanceOptions = {
    port: positiveIntegerEnv('WORKER_PERF_PORT', 8787),
    outputDir: process.env.WORKER_PERF_OUTPUT_DIR ?? '.tmp/worker-perf',
    duration: positiveIntegerEnv('WORKER_PERF_DURATION', 5),
    warmup: positiveIntegerEnv('WORKER_PERF_WARMUP', 1),
    mixedDuration: positiveIntegerEnv('WORKER_PERF_MIXED_DURATION', 10),
    mixedWarmup: positiveIntegerEnv('WORKER_PERF_MIXED_WARMUP', 2),
    mixedConcurrency: positiveIntegerEnv('WORKER_PERF_MIXED_CONCURRENCY', 16),
    mixedBatch: positiveIntegerEnv('WORKER_PERF_MIXED_BATCH', 100),
    pauseMs: positiveIntegerEnv('WORKER_PERF_PAUSE_MS', 250),
    progressMs: positiveIntegerEnv('WORKER_PERF_PROGRESS_MS', 2500),
    maxPendingJobs: positiveIntegerEnv('WORKER_PERF_MAX_PENDING_JOBS', 500_000),
    readyTimeoutMs: positiveIntegerEnv('WORKER_PERF_READY_TIMEOUT_MS', 120_000),
    requestTimeoutMs: positiveIntegerEnv('WORKER_PERF_REQUEST_TIMEOUT_MS', 5_000),
    coreIterations: positiveIntegerEnv('WORKER_PERF_CORE_ITERATIONS', 30_000),
    coreDecodeIterations: positiveIntegerEnv('WORKER_PERF_CORE_DECODE_ITERATIONS', 3_000),
    coreWarmup: positiveIntegerEnv('WORKER_PERF_CORE_WARMUP', 1_000),
    coreDeepDepth: positiveIntegerEnv('WORKER_PERF_CORE_DEEP_DEPTH', 20_000),
    skipCore: process.env.WORKER_PERF_SKIP_CORE === '1',
    compare: process.env.WORKER_PERF_COMPARE ?? '',
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }
    if (arg === '--skip-core') {
      values.skipCore = true;
      continue;
    }
    const [key, inline] = arg.startsWith('--') ? arg.slice(2).split('=', 2) : ['', undefined];
    if (!key) throw new Error(`unknown argument: ${arg}`);
    const raw = inline ?? args[++index];
    if (raw === undefined) throw new Error(`missing value for --${key}`);
    setOption(values, key, raw);
  }

  return values;
}

function setOption(values: PerformanceOptions, key: string, raw: string): void {
  switch (key) {
    case 'port':
      values.port = positiveInteger(raw, '--port');
      break;
    case 'output-dir':
      values.outputDir = raw;
      break;
    case 'duration':
      values.duration = positiveInteger(raw, '--duration');
      break;
    case 'warmup':
      values.warmup = positiveInteger(raw, '--warmup');
      break;
    case 'mixed-duration':
      values.mixedDuration = positiveInteger(raw, '--mixed-duration');
      break;
    case 'mixed-warmup':
      values.mixedWarmup = positiveInteger(raw, '--mixed-warmup');
      break;
    case 'compare':
      values.compare = raw;
      break;
    case 'max-pending-jobs':
      values.maxPendingJobs = positiveInteger(raw, '--max-pending-jobs');
      break;
    default:
      throw new Error(`unknown option --${key}`);
  }
}

function printHelp(): void {
  console.log(`Usage:
  pnpm perf:worker
  pnpm perf:worker -- --duration 10 --mixed-duration 20
  pnpm perf:worker -- --compare .tmp/worker-perf/20260711-120000/summary.json

Runs the local Cloudflare OTel Worker producer performance suite:
  - materializes an ignored local wrangler config with required secrets
  - prepares local D1 migrations and the local perf API key
  - starts provon-otel on localhost
  - runs OTLP quick matrix and mixed-signal benchmark
  - writes CSV, summary.json, report.md, and compares with the previous latest run

Options:
  --duration N          Quick matrix measured seconds per scenario. Default 5.
  --warmup N            Quick matrix warmup seconds. Default 1.
  --mixed-duration N    Mixed benchmark measured seconds. Default 10.
  --mixed-warmup N      Mixed benchmark warmup seconds. Default 2.
  --output-dir PATH     Artifact directory. Default .tmp/worker-perf.
  --compare PATH        Compare against a specific summary.json instead of latest.
  --skip-core           Skip the core telemetry ingest microbenchmark.
`);
}

function materializePerfWranglerConfig(outPath: string): void {
  const sourcePath = resolve(repoRoot, 'services/cloudflare/wrangler.otel.toml');
  if (!existsSync(sourcePath)) throw new Error(`missing ${relative(sourcePath)}`);

  const localVars = loadLocalVars();
  const vars = new Map<string, string>();
  const authSecret =
    firstNonEmpty(process.env.PROVON_AUTH_SECRET, localVars.PROVON_AUTH_SECRET) ??
    'local-worker-perf-auth-secret';
  const basinSqlToken =
    firstNonEmpty(process.env.PROVON_BASIN_SQL_TOKEN, localVars.PROVON_BASIN_SQL_TOKEN) ??
    'replace-with-your-basin-sql-token';

  vars.set('PROVON_AUTH_SECRET', authSecret);
  vars.set('PROVON_BASIN_SQL_TOKEN', basinSqlToken);
  vars.set('PROVON_OTLP_MAX_PENDING_JOBS', String(options.maxPendingJobs));

  const source = readFileSync(sourcePath, 'utf8');
  let rendered = injectVarsIntoToml(source, vars);
  rendered = ensureTelemetryWarehouseExecutorBinding(rendered);
  writeFileSync(outPath, rendered);
  console.log(`[worker perf] temp config ${relative(outPath)}`);
}

function loadLocalVars(): Record<string, string> {
  const values: Record<string, string> = {};
  const devVarsPath = resolve(repoRoot, '.dev.vars');
  if (!existsSync(devVarsPath)) return values;
  for (const rawLine of readFileSync(devVarsPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const equalsAt = line.indexOf('=');
    if (equalsAt <= 0) continue;
    values[line.slice(0, equalsAt).trim()] = unquote(line.slice(equalsAt + 1).trim());
  }
  return values;
}

function injectVarsIntoToml(contents: string, vars: ReadonlyMap<string, string>): string {
  const lines = contents.split(/\r?\n/);
  const output = [];
  const varNames = new Set(vars.keys());
  let inVars = false;
  let varsSectionIndex = -1;

  for (const rawLine of lines) {
    const line = stripInlineComment(rawLine).trim();
    const section = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (section) {
      inVars = section[1]!.trim() === 'vars';
      output.push(rawLine);
      if (inVars) varsSectionIndex = output.length - 1;
      continue;
    }

    if (inVars) {
      const assignment = /^([A-Z0-9_]+)\s*=/.exec(line);
      if (assignment && varNames.has(assignment[1]!)) continue;
    }

    output.push(rawLine);
  }

  const renderedVars = Array.from(vars.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`);

  if (varsSectionIndex === -1) {
    output.unshift('[vars]', ...renderedVars, '');
  } else {
    output.splice(varsSectionIndex + 1, 0, ...renderedVars);
  }

  return output.join('\n');
}

function ensureTelemetryWarehouseExecutorBinding(contents: string): string {
  if (contents.includes('PROVON_TELEMETRY_WAREHOUSE_EXECUTOR')) return contents;
  return `${contents.trimEnd()}

[[services]]
binding = "PROVON_TELEMETRY_WAREHOUSE_EXECUTOR"
service = "provon-telemetry-warehouse"
`;
}

async function applyLocalD1Migrations(): Promise<void> {
  await runPnpm(
    [
      'exec',
      'wrangler',
      'd1',
      'migrations',
      'apply',
      'provon-meta',
      '--local',
      '--config',
      'services/cloudflare/wrangler.otel.toml',
    ],
    {
      name: 'local D1 migrations',
      env: { CI: 'true' },
    },
  );
}

async function seedPerfProject(): Promise<void> {
  const now = Date.now();
  const secretKey = 'sk_provon_DemoWorkspace20260903aa';
  const hashedSecretKey = createHash('sha256').update(secretKey).digest('base64url');
  const sql = `
INSERT INTO organizations
  (id, slug, name, kind, created_at, updated_at, deleted_at)
VALUES
  ('local', 'local', 'Local workspace', 'standard', ${now}, ${now}, NULL)
ON CONFLICT(id) DO UPDATE SET
  name = excluded.name,
  deleted_at = NULL,
  updated_at = excluded.updated_at;

INSERT INTO projects
  (id, org_id, slug, name, description, raw_payload_retention_days, archive_enabled, activated_at, created_at, updated_at, deleted_at)
VALUES
  ('local', 'local', 'local', 'Local project', 'Local Worker performance test project.', 30, 1, ${now}, ${now}, ${now}, NULL)
ON CONFLICT(id) DO UPDATE SET
  org_id = excluded.org_id,
  deleted_at = NULL,
  updated_at = excluded.updated_at;

INSERT INTO api_keys
  (id, org_id, project_id, capabilities, hashed_secret_key, display_secret_key, note, created_by_user_id, created_at, last_used_at, revoked_at)
VALUES
  (
    'api_key_seed_local',
    'local',
    'local',
    json_array('telemetry:ingest', 'telemetry:read', 'gateway:invoke', 'model-pricing:read', 'workspace:read'),
    '${hashedSecretKey}',
    'sk_provon_De...03aa',
    'Local Worker performance test API key.',
    NULL,
    ${now},
    NULL,
    NULL
  )
ON CONFLICT(id) DO UPDATE SET
  org_id = excluded.org_id,
  project_id = excluded.project_id,
  capabilities = excluded.capabilities,
  hashed_secret_key = excluded.hashed_secret_key,
  revoked_at = NULL;
`;
  await executeLocalD1(sql, 'seed local perf project');
}

async function clearAdmissionState(): Promise<void> {
  const sql = `
CREATE TABLE IF NOT EXISTS ingest_admission_state (
  job_id TEXT PRIMARY KEY NOT NULL,
  org_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  signal TEXT NOT NULL,
  reserved_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
DELETE FROM ingest_admission_state;
`;
  await executeLocalD1(sql, 'clear ingest admission state');
}

async function executeLocalD1(sql: string, name: string): Promise<void> {
  const args = [
    'exec',
    'wrangler',
    'd1',
    'execute',
    'provon-meta',
    '--local',
    '--config',
    'services/cloudflare/wrangler.otel.toml',
    '--command',
    sql,
  ];
  await runPnpm(args, {
    name,
    displayArgs: args.map((arg) => (arg === sql ? '<sql>' : arg)),
  });
}

async function startWorker(): Promise<void> {
  const args = [
    ...pnpm.argsPrefix,
    'exec',
    'wrangler',
    'dev',
    '--config',
    tempConfigPath,
    '--port',
    String(options.port),
  ];
  console.log(`\n[worker perf] starting worker`);
  console.log(
    `$ ${pnpmCommandLine(repoRoot, ['exec', 'wrangler', 'dev', '--config', relative(tempConfigPath), '--port', String(options.port)])}`,
  );

  const runningWorker = spawn(pnpm.command, args, {
    cwd: repoRoot,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  workerProcess = runningWorker;
  runningWorker.on('exit', (code, signal) => {
    workerExit = { code, signal };
  });
  captureWorkerLogs(runningWorker.stdout, 'stdout');
  captureWorkerLogs(runningWorker.stderr, 'stderr');

  await waitForReady();
}

async function waitForReady(): Promise<void> {
  const deadline = Date.now() + options.readyTimeoutMs;
  let lastMessage = 'not attempted';
  while (Date.now() < deadline) {
    if (workerExit) {
      throw new Error(
        `wrangler dev exited before ready (code ${workerExit.code ?? 'null'}, signal ${
          workerExit.signal ?? 'none'
        })`,
      );
    }
    try {
      const response = await fetch(`${baseUrl}/healthz`, {
        signal: AbortSignal.timeout(options.requestTimeoutMs),
      });
      lastMessage = `HTTP ${response.status}`;
      if (response.ok) {
        console.log(`[worker perf] worker ready: ${lastMessage}`);
        return;
      }
    } catch (err) {
      lastMessage = err instanceof Error ? err.message : String(err);
    }
    await sleep(1_000);
  }
  throw new Error(`worker did not become ready within ${options.readyTimeoutMs}ms: ${lastMessage}`);
}

async function smokeOtlpIngest(): Promise<void> {
  const body = JSON.stringify({
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                traceId: '00000000000000000000000000000001',
                spanId: '0000000000000001',
                name: 'worker.perf.smoke',
                startTimeUnixNano: '1700000000000000000',
                endTimeUnixNano: '1700000000000100000',
              },
            ],
          },
        ],
      },
    ],
  });
  const response = await fetch(`${baseUrl}/v1/traces`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer sk_provon_DemoWorkspace20260903aa',
      'content-type': 'application/json',
    },
    body,
    signal: AbortSignal.timeout(options.requestTimeoutMs),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`OTLP smoke failed with HTTP ${response.status}: ${text.slice(0, 400)}`);
  }
  console.log(`[worker perf] OTLP smoke: HTTP ${response.status}`);
}

async function runPnpm(args: readonly string[], opts: RunOptions = {}): Promise<void> {
  console.log(`\n[worker perf] ${opts.name ?? args.join(' ')}`);
  console.log(`$ ${pnpmCommandLine(repoRoot, opts.displayArgs ?? args)}`);
  await runCommand(pnpm.command, [...pnpm.argsPrefix, ...args], {
    env: { ...process.env, ...(opts.env ?? {}) },
    ...(opts.teePath ? { teePath: opts.teePath } : {}),
  });
}

async function runCommand(
  command: string,
  args: readonly string[],
  opts: Pick<RunOptions, 'env' | 'teePath'> = {},
): Promise<void> {
  await new Promise<void>((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let tee = '';
    child.stdout.on('data', (chunk) => {
      process.stdout.write(chunk);
      if (opts.teePath) tee += chunk;
    });
    child.stderr.on('data', (chunk) => {
      process.stderr.write(chunk);
      if (opts.teePath) tee += chunk;
    });
    child.on('error', rejectRun);
    child.on('exit', (code, signal) => {
      if (opts.teePath) {
        mkdirSync(dirname(opts.teePath), { recursive: true });
        writeFileSync(opts.teePath, tee);
      }
      if (code === 0) {
        resolveRun();
        return;
      }
      rejectRun(
        new Error(
          signal
            ? `${command} ${args.join(' ')} terminated by ${signal}`
            : `${command} ${args.join(' ')} exited with ${code}`,
        ),
      );
    });
  });
}

function buildSummary(paths: SummaryPaths): PerformanceSummary {
  const quickRows = parseCsv(readFileSync(paths.quickCsv, 'utf8'));
  const mixedRows = parseCsv(readFileSync(paths.mixedCsv, 'utf8'));
  const scenarios: Record<string, ScenarioRow> = {};
  for (const row of [...quickRows, ...mixedRows]) {
    const key =
      row.signal === 'mixed'
        ? `mixed_b${row.batch}_c${row.concurrency}`
        : `${row.signal}_b${row.batch}_c${row.concurrency}`;
    scenarios[key] = row;
  }

  return {
    runId,
    startedAt: new Date().toISOString(),
    baseUrl,
    artifacts: {
      runDir: relative(runDir),
      quickCsv: relative(paths.quickCsv),
      mixedCsv: relative(paths.mixedCsv),
      ...(paths.coreOutput ? { coreOutput: relative(paths.coreOutput) } : {}),
    },
    options: {
      duration: options.duration,
      warmup: options.warmup,
      mixedDuration: options.mixedDuration,
      mixedWarmup: options.mixedWarmup,
      mixedConcurrency: options.mixedConcurrency,
      mixedBatch: options.mixedBatch,
      skipCore: options.skipCore,
    },
    scenarios,
  };
}

function renderReport(summary: PerformanceSummary, previous: PerformanceSummary | null): string {
  const rows: Array<readonly [string, string]> = [
    ['traces_b100_c16', 'traces batch=100 c=16'],
    ['logs_b100_c16', 'logs batch=100 c=16'],
    ['metrics_b100_c16', 'metrics batch=100 c=16'],
    [`mixed_b${options.mixedBatch}_c${options.mixedConcurrency}`, 'mixed batch=100 c=16'],
  ];
  const lines = [
    `# Worker Perf ${summary.runId}`,
    '',
    `Artifacts: \`${summary.artifacts.runDir}\``,
    '',
    '| Scenario | records/s | p95 ms | p99 ms | failed | delta vs previous |',
    '|---|---:|---:|---:|---:|---|',
  ];

  for (const [key, label] of rows) {
    const current = summary.scenarios[key];
    const before = previous?.scenarios?.[key];
    lines.push(
      [
        label,
        formatNumber(current?.records_s),
        formatNumber(current?.p95_ms),
        formatNumber(current?.p99_ms),
        String(current?.failed ?? '-'),
        formatDelta(current, before),
      ]
        .join(' | ')
        .replace(/^/, '| ') + ' |',
    );
  }

  lines.push('');
  if (previous) {
    lines.push(`Compared with: \`${previous.runId ?? 'previous'}\``);
  } else {
    lines.push('Compared with: no previous summary found.');
  }
  lines.push('');
  lines.push(
    'Notes: this suite measures the local OTel Worker producer path only: auth, D1 admission, R2 staging, and Queue enqueue.',
  );
  lines.push(
    'It does not measure the telemetry-pipeline consumer decode/write or remote Basin SQL latency.',
  );
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function formatDelta(current: ScenarioRow | undefined, before: ScenarioRow | undefined): string {
  if (!current || !before) return '-';
  const throughput = percentDelta(current.records_s, before.records_s);
  const p95 = percentDelta(current.p95_ms, before.p95_ms);
  const p99 = percentDelta(current.p99_ms, before.p99_ms);
  return `records ${signedPercent(throughput)}, p95 ${signedPercent(p95)}, p99 ${signedPercent(p99)}`;
}

function percentDelta(current: number, before: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(before) || before === 0) return null;
  return ((current - before) / before) * 100;
}

function signedPercent(value: number | null): string {
  if (value === null) return 'n/a';
  return `${value >= 0 ? '+' : ''}${value.toFixed(1)}%`;
}

function parseCsv(contents: string): ScenarioRow[] {
  const lines = contents.trim().split(/\r?\n/);
  if (lines.length <= 1) return [];
  const headers = parseCsvLine(lines[0]!);
  return lines.slice(1).map((line) => {
    const cells = parseCsvLine(line);
    const row: Record<string, string | number> = {};
    headers.forEach((header, index) => {
      row[header] = cells[index] ?? '';
    });
    for (const key of [
      'batch',
      'concurrency',
      'duration_s',
      'elapsed_s',
      'requests',
      'accepted',
      'failed',
      'req_s',
      'records_s',
      'bytes_s',
      'p50_ms',
      'p95_ms',
      'p99_ms',
      'max_ms',
    ]) {
      row[key] = Number(row[key]);
    }
    return row as ScenarioRow;
  });
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      cells.push(cell);
      cell = '';
    } else {
      cell += char;
    }
  }
  cells.push(cell);
  return cells;
}

function readPreviousSummary(latestPath: string, explicitPath: string): PerformanceSummary | null {
  const target = explicitPath ? resolve(repoRoot, explicitPath) : latestPath;
  if (!existsSync(target)) return null;
  try {
    return JSON.parse(readFileSync(target, 'utf8')) as PerformanceSummary;
  } catch {
    return null;
  }
}

function captureWorkerLogs(stream: Readable, source: 'stdout' | 'stderr'): void {
  stream.setEncoding('utf8');
  let buffered = '';
  stream.on('data', (chunk) => {
    buffered += chunk;
    const lines = buffered.split(/\r?\n/);
    buffered = lines.pop() ?? '';
    for (const line of lines) rememberWorkerLog(`[${source}] ${line}`);
  });
}

function rememberWorkerLog(line: string): void {
  recentWorkerLogs.push(line);
  if (recentWorkerLogs.length > 100) recentWorkerLogs.shift();
}

function printRecentWorkerLogs(): void {
  if (recentWorkerLogs.length === 0) return;
  console.error('\nRecent Wrangler logs:');
  for (const line of recentWorkerLogs) console.error(line);
}

async function stopWorker(): Promise<void> {
  if (!workerProcess || workerExit) return;
  const runningWorker = workerProcess;
  runningWorker.kill('SIGTERM');
  await Promise.race([
    new Promise<void>((resolveStop) => runningWorker.once('exit', () => resolveStop())),
    sleep(5_000).then(() => runningWorker.kill('SIGKILL')),
  ]);
}

function timestampId(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function positiveIntegerEnv(name: string, fallback: number): number {
  const value = process.env[name];
  return value === undefined ? fallback : positiveInteger(value, name);
}

function positiveInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return parsed;
}

function formatNumber(value: number | undefined): string {
  return value !== undefined && Number.isFinite(value)
    ? value.toLocaleString('en-US', { maximumFractionDigits: 1 })
    : '-';
}

function stripInlineComment(line: string): string {
  const commentAt = line.indexOf('#');
  return commentAt === -1 ? line : line.slice(0, commentAt);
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

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function relative(path: string): string {
  return path.startsWith(repoRoot) ? path.slice(repoRoot.length + 1) : path;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
