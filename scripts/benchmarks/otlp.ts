#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const DEFAULT_BASE_URL = 'http://127.0.0.1:3000';
const DEFAULT_API_KEY = 'sk_provon_DemoWorkspace20260903aa';
const SIGNALS = new Set<Signal>(['traces', 'logs', 'metrics', 'mixed']);

type Signal = 'traces' | 'logs' | 'metrics' | 'mixed';
type ConcreteSignal = Exclude<Signal, 'mixed'>;
type CsvValue = string | number;

interface BenchOptions {
  baseUrl: string;
  apiKey: string;
  signal: Signal;
  duration: number;
  warmup: number;
  concurrency: number;
  batch: number;
  timeoutMs: number;
  progressIntervalMs: number;
  pauseMs: number;
  matrix: '' | 'quick' | 'full';
  csv: string;
  help: boolean;
}

interface Payload {
  path: string;
  body: string;
  bodyBytes: number;
  records: number;
}

type Payloads = Record<ConcreteSignal, Payload>;

interface PhaseStats {
  requests: number;
  accepted: number;
  failed: number;
  bytes: number;
  statusCounts: Map<number, number>;
  latencies: number[];
}

interface PhaseResult {
  elapsedSeconds: number;
  requests: number;
  accepted: number;
  failed: number;
  bytes: number;
  requestRate: number;
  recordRate: number;
  byteRate: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  statusCounts: Record<string, number>;
}

interface BenchResult extends PhaseResult {
  startedAt: string;
  signal: Signal;
  batch: number;
  concurrency: number;
  durationSeconds: number;
  baseUrl: string;
}

const opts = parseArgs(process.argv.slice(2));

if (opts.help) {
  printHelp();
  process.exit(0);
}

await main(opts);

async function main(options: BenchOptions): Promise<void> {
  if (options.matrix) {
    const results: BenchResult[] = [];
    for (const runOptions of matrixRuns(options)) {
      results.push(await runBenchmark(runOptions));
      await sleep(options.pauseMs);
    }
    printMatrix(results);
    if (options.csv) await writeCsv(options.csv, results);
    return;
  }

  const result = await runBenchmark(options);
  printSummary(result);
  if (options.csv) await writeCsv(options.csv, [result]);
}

async function runBenchmark(options: BenchOptions): Promise<BenchResult> {
  await assertServerReady(options);

  const payloads = createPayloads(options.batch);
  const warmupSeconds = Math.min(options.warmup, Math.max(0, options.duration - 1));
  if (warmupSeconds > 0) {
    log(
      `warmup signal=${options.signal} batch=${options.batch} concurrency=${options.concurrency} duration=${warmupSeconds}s`,
    );
    await runPhase({ ...options, duration: warmupSeconds }, payloads, false);
  }

  log(
    `benchmark signal=${options.signal} batch=${options.batch} concurrency=${options.concurrency} duration=${options.duration}s`,
  );
  const startedAt = new Date();
  const result = await runPhase(options, payloads, true);
  return {
    ...result,
    startedAt: startedAt.toISOString(),
    signal: options.signal,
    batch: options.batch,
    concurrency: options.concurrency,
    durationSeconds: options.duration,
    baseUrl: options.baseUrl,
  };
}

async function runPhase(
  options: BenchOptions,
  payloads: Payloads,
  reportProgress: boolean,
): Promise<PhaseResult> {
  const stats: PhaseStats = {
    requests: 0,
    accepted: 0,
    failed: 0,
    bytes: 0,
    statusCounts: new Map(),
    latencies: [],
  };
  let next = 0;
  let stopped = false;
  const deadline = performance.now() + options.duration * 1000;
  let progressTimer: NodeJS.Timeout | undefined;

  if (reportProgress) {
    progressTimer = setInterval(() => {
      const elapsed = Math.max(
        0.001,
        options.duration - Math.max(0, deadline - performance.now()) / 1000,
      );
      log(
        `progress req/s=${formatRate(stats.requests, elapsed)} records/s=${formatRate(stats.accepted, elapsed)} failed=${stats.failed}`,
      );
    }, options.progressIntervalMs);
    progressTimer.unref?.();
  }

  async function worker(): Promise<void> {
    while (!stopped && performance.now() < deadline) {
      const id = next++;
      const target = targetForRequest(options.signal, id, payloads);
      await sendRequest(options, target, stats);
    }
  }

  const phaseStarted = performance.now();
  await Promise.all(Array.from({ length: options.concurrency }, () => worker()));
  stopped = true;
  if (progressTimer) clearInterval(progressTimer);
  const elapsedMs = performance.now() - phaseStarted;
  return summarizeStats(stats, elapsedMs);
}

async function sendRequest(
  options: BenchOptions,
  target: Payload,
  stats: PhaseStats,
): Promise<void> {
  const started = performance.now();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
    const response = await fetch(`${options.baseUrl}${target.path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${options.apiKey}`,
        'content-type': 'application/json',
      },
      body: target.body,
      signal: controller.signal,
    });
    clearTimeout(timeout);

    const elapsed = performance.now() - started;
    const text = await response.text();
    stats.requests += 1;
    stats.bytes += target.bodyBytes;
    stats.latencies.push(elapsed);
    stats.statusCounts.set(response.status, (stats.statusCounts.get(response.status) ?? 0) + 1);

    if (!response.ok) {
      stats.failed += 1;
      return;
    }

    let accepted = 0;
    try {
      const body = JSON.parse(text) as Record<string, unknown>;
      if (body.queued === true) {
        accepted = target.records;
      } else {
        accepted = Number(body.accepted ?? body.acceptedRecords ?? 0);
      }
    } catch {
      stats.failed += 1;
      return;
    }
    stats.accepted += Number.isFinite(accepted) ? accepted : 0;
  } catch {
    stats.requests += 1;
    stats.failed += 1;
    stats.latencies.push(performance.now() - started);
  }
}

async function assertServerReady(options: BenchOptions): Promise<void> {
  const response = await fetch(`${options.baseUrl}/healthz`, {
    headers: { authorization: `Bearer ${options.apiKey}` },
    signal: AbortSignal.timeout(options.timeoutMs),
  }).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot reach ${options.baseUrl}/healthz: ${detail}`);
  });
  if (!response.ok) throw new Error(`health check failed with HTTP ${response.status}`);
}

function createPayloads(batch: number): Payloads {
  const traces = JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'provon-otlp-bench' } }],
        },
        scopeSpans: [
          {
            scope: { name: 'provon-otlp-bench' },
            spans: Array.from({ length: batch }, (_, index) => ({
              traceId: hex(index + 1, 32),
              spanId: hex(index + 1, 16),
              parentSpanId: index === 0 ? undefined : hex(index, 16),
              name: 'bench.trace',
              kind: 1,
              startTimeUnixNano: String(1_700_000_000_000_000_000n + BigInt(index * 1_000)),
              endTimeUnixNano: String(1_700_000_000_000_500_000n + BigInt(index * 1_000)),
              attributes: [
                { key: 'provon.bench.signal', value: { stringValue: 'traces' } },
                { key: 'provon.bench.index', value: { intValue: String(index) } },
              ],
            })),
          },
        ],
      },
    ],
  });

  const logs = JSON.stringify({
    resourceLogs: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'provon-otlp-bench' } }],
        },
        scopeLogs: [
          {
            scope: { name: 'provon-otlp-bench' },
            logRecords: Array.from({ length: batch }, (_, index) => ({
              traceId: hex(index + 1, 32),
              spanId: hex(index + 1, 16),
              timeUnixNano: String(1_700_000_000_000_000_000n + BigInt(index * 1_000)),
              severityText: 'INFO',
              eventName: 'provon.bench.log',
              body: { stringValue: 'provon local OTLP benchmark log record' },
              attributes: [
                { key: 'provon.bench.signal', value: { stringValue: 'logs' } },
                { key: 'provon.bench.index', value: { intValue: String(index) } },
              ],
            })),
          },
        ],
      },
    ],
  });

  const metrics = JSON.stringify({
    resourceMetrics: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'provon-otlp-bench' } }],
        },
        scopeMetrics: [
          {
            scope: { name: 'provon-otlp-bench' },
            metrics: [
              {
                name: 'provon.bench.records',
                unit: '1',
                sum: {
                  aggregationTemporality: 2,
                  isMonotonic: true,
                  dataPoints: Array.from({ length: batch }, (_, index) => ({
                    startTimeUnixNano: '1700000000000000000',
                    timeUnixNano: String(1_700_000_000_000_000_000n + BigInt(index * 1_000)),
                    asInt: '1',
                    attributes: [
                      { key: 'provon.bench.signal', value: { stringValue: 'metrics' } },
                      { key: 'provon.bench.index', value: { intValue: String(index) } },
                    ],
                  })),
                },
              },
            ],
          },
        ],
      },
    ],
  });

  return {
    traces: {
      path: '/v1/traces',
      body: traces,
      bodyBytes: Buffer.byteLength(traces),
      records: batch,
    },
    logs: { path: '/v1/logs', body: logs, bodyBytes: Buffer.byteLength(logs), records: batch },
    metrics: {
      path: '/v1/metrics',
      body: metrics,
      bodyBytes: Buffer.byteLength(metrics),
      records: batch,
    },
  };
}

function targetForRequest(signal: Signal, requestIndex: number, payloads: Payloads): Payload {
  if (signal !== 'mixed') return payloads[signal];
  const signals: readonly ConcreteSignal[] = ['traces', 'logs', 'metrics'];
  return payloads[signals[requestIndex % signals.length]!];
}

function summarizeStats(stats: PhaseStats, elapsedMs: number): PhaseResult {
  const elapsedSeconds = elapsedMs / 1000;
  const sorted = [...stats.latencies].sort((a, b) => a - b);
  return {
    elapsedSeconds,
    requests: stats.requests,
    accepted: stats.accepted,
    failed: stats.failed,
    bytes: stats.bytes,
    requestRate: stats.requests / elapsedSeconds,
    recordRate: stats.accepted / elapsedSeconds,
    byteRate: stats.bytes / elapsedSeconds,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
    maxMs: sorted.at(-1) ?? 0,
    statusCounts: Object.fromEntries([...stats.statusCounts].sort(([a], [b]) => a - b)),
  };
}

function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1);
  return sorted[index] ?? 0;
}

function printSummary(result: BenchResult): void {
  console.log('');
  console.log('OTLP benchmark summary');
  console.log(`base:        ${result.baseUrl}`);
  console.log(`signal:      ${result.signal}`);
  console.log(`batch:       ${result.batch}`);
  console.log(`concurrency: ${result.concurrency}`);
  console.log(`elapsed:     ${result.elapsedSeconds.toFixed(2)}s`);
  console.log(`requests:    ${result.requests} (${result.requestRate.toFixed(2)} req/s)`);
  console.log(`accepted:    ${result.accepted} (${result.recordRate.toFixed(2)} records/s)`);
  console.log(`failed:      ${result.failed}`);
  console.log(`throughput:  ${formatBytes(result.byteRate)}/s`);
  console.log(
    `latency:     p50=${result.p50Ms.toFixed(2)}ms p95=${result.p95Ms.toFixed(2)}ms p99=${result.p99Ms.toFixed(2)}ms max=${result.maxMs.toFixed(2)}ms`,
  );
  console.log(`statuses:    ${JSON.stringify(result.statusCounts)}`);
}

function printMatrix(results: readonly BenchResult[]): void {
  console.log('');
  console.log('signal,batch,concurrency,req_s,records_s,p50_ms,p95_ms,p99_ms,failed,statuses');
  for (const result of results) {
    console.log(csvRow(result).join(','));
  }
}

async function writeCsv(path: string, results: readonly BenchResult[]): Promise<void> {
  const rows: CsvValue[][] = [
    [
      'started_at',
      'base_url',
      'signal',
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
      'statuses',
    ],
    ...results.map(csvRow),
  ];
  await writeFile(path, `${rows.map((row) => row.map(csvCell).join(',')).join('\n')}\n`);
  log(`wrote CSV ${path}`);
}

function csvRow(result: BenchResult): CsvValue[] {
  return [
    result.startedAt,
    result.baseUrl,
    result.signal,
    result.batch,
    result.concurrency,
    result.durationSeconds,
    result.elapsedSeconds.toFixed(3),
    result.requests,
    result.accepted,
    result.failed,
    result.requestRate.toFixed(3),
    result.recordRate.toFixed(3),
    result.byteRate.toFixed(3),
    result.p50Ms.toFixed(3),
    result.p95Ms.toFixed(3),
    result.p99Ms.toFixed(3),
    result.maxMs.toFixed(3),
    JSON.stringify(result.statusCounts),
  ];
}

function csvCell(value: CsvValue): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function matrixRuns(options: BenchOptions): BenchOptions[] {
  const quick = options.matrix === 'quick';
  const signals: Signal[] = options.signal === 'mixed' ? ['mixed'] : ['traces', 'logs', 'metrics'];
  const batches = quick ? [10, 100] : [1, 10, 100, 1000];
  const concurrencies = quick ? [1, 16] : [1, 4, 16, 64, 128];
  const runs: BenchOptions[] = [];
  for (const signal of signals) {
    for (const batch of batches) {
      for (const concurrency of concurrencies) {
        runs.push({ ...options, signal, batch, concurrency });
      }
    }
  }
  if (!quick && options.signal !== 'mixed') {
    for (const concurrency of [16, 64, 128]) {
      runs.push({ ...options, signal: 'mixed', batch: 100, concurrency });
    }
  }
  return runs;
}

function parseArgs(args: readonly string[]): BenchOptions {
  const values: BenchOptions = {
    baseUrl: env('PROVON_BENCH_BASE_URL', DEFAULT_BASE_URL),
    apiKey: env('PROVON_BENCH_API_KEY', DEFAULT_API_KEY),
    signal: env('PROVON_BENCH_SIGNAL', 'traces') as Signal,
    duration: intEnv('PROVON_BENCH_DURATION', 30),
    warmup: intEnv('PROVON_BENCH_WARMUP', 5),
    concurrency: intEnv('PROVON_BENCH_CONCURRENCY', 16),
    batch: intEnv('PROVON_BENCH_BATCH', 100),
    timeoutMs: intEnv('PROVON_BENCH_TIMEOUT_MS', 30_000),
    progressIntervalMs: intEnv('PROVON_BENCH_PROGRESS_MS', 5_000),
    pauseMs: intEnv('PROVON_BENCH_PAUSE_MS', 1_000),
    matrix: '' as const,
    csv: '',
    help: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') {
      values.help = true;
      continue;
    }
    if (arg === '--matrix') {
      values.matrix = 'full';
      continue;
    }
    if (arg.startsWith('--matrix=')) {
      values.matrix = (arg.slice('--matrix='.length) || 'full') as BenchOptions['matrix'];
      continue;
    }
    const [key, inline] = arg.startsWith('--') ? arg.slice(2).split('=', 2) : ['', undefined];
    if (!key) throw new Error(`unknown argument: ${arg}`);
    const raw = inline ?? args[++index];
    if (raw === undefined) throw new Error(`missing value for --${key}`);
    setOption(values, key, raw);
  }

  values.baseUrl = values.baseUrl.replace(/\/+$/u, '');
  if (!SIGNALS.has(values.signal))
    throw new Error(`--signal must be one of ${[...SIGNALS].join(', ')}`);
  if (!['', 'quick', 'full'].includes(values.matrix)) {
    throw new Error('--matrix must be quick or full');
  }
  for (const key of ['duration', 'concurrency', 'batch', 'timeoutMs'] as const) {
    if (!Number.isInteger(values[key]) || values[key] <= 0)
      throw new Error(`--${kebab(key)} must be positive`);
  }
  if (values.warmup < 0) throw new Error('--warmup must be non-negative');
  return values;
}

function setOption(values: BenchOptions, key: string, raw: string): void {
  switch (key) {
    case 'base':
    case 'base-url':
      values.baseUrl = raw;
      break;
    case 'api-key':
      values.apiKey = raw;
      break;
    case 'signal':
      values.signal = raw as Signal;
      break;
    case 'duration':
      values.duration = Number(raw);
      break;
    case 'warmup':
      values.warmup = Number(raw);
      break;
    case 'concurrency':
      values.concurrency = Number(raw);
      break;
    case 'batch':
      values.batch = Number(raw);
      break;
    case 'timeout-ms':
      values.timeoutMs = Number(raw);
      break;
    case 'progress-ms':
      values.progressIntervalMs = Number(raw);
      break;
    case 'pause-ms':
      values.pauseMs = Number(raw);
      break;
    case 'csv':
      values.csv = raw;
      break;
    default:
      throw new Error(`unknown option --${key}`);
  }
}

function printHelp(): void {
  console.log(`Usage:
  pnpm bench:otlp -- --signal traces --duration 60 --concurrency 64 --batch 100
  pnpm bench:otlp -- --signal mixed --duration 60 --concurrency 64 --batch 100 --csv otlp.csv
  pnpm bench:otlp -- --matrix=quick --duration 15 --warmup 3 --csv otlp-quick.csv

Options:
  --base-url URL       Server base URL. Default: ${DEFAULT_BASE_URL}
  --api-key KEY        Bearer token. Default: ${DEFAULT_API_KEY}
  --signal NAME        traces, logs, metrics, or mixed. Default: traces
  --duration SECONDS   Measured run duration. Default: 30
  --warmup SECONDS     Warmup duration before each measured run. Default: 5
  --concurrency N      Concurrent request workers. Default: 16
  --batch N            OTLP records per request. Default: 100
  --matrix[=MODE]      Run quick or full matrix. Default MODE: full
  --csv PATH           Write CSV results.
`);
}

function env(name: string, fallback: string): string {
  return process.env[name] || fallback;
}

function intEnv(name: string, fallback: number): number {
  const value = process.env[name];
  return value === undefined ? fallback : Number(value);
}

function hex(value: number, width: number): string {
  return BigInt(value).toString(16).padStart(width, '0').slice(-width);
}

function formatRate(value: number, seconds: number): string {
  return (value / seconds).toFixed(2);
}

function formatBytes(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(2)} ${units[unit] ?? 'B'}`;
}

function kebab(value: string): string {
  return value.replace(/[A-Z]/gu, (match) => `-${match.toLowerCase()}`);
}

function log(message: string): void {
  process.stderr.write(`[bench:otlp] ${message}\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
