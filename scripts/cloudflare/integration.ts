import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { parse, type TomlTable } from 'smol-toml';
import { pnpmCommandLine, pnpmInvocation } from '../tooling/pnpm.js';
import { repositoryRoot } from '../tooling/repository.js';
import { workerConfigTargets, workerValidationTargets } from './lib/validation-targets.js';
import { materializeWorkerConfigs } from './lib/local-config.js';
import { createIntegrationBindings } from './integration-bindings.js';

const repoRoot = repositoryRoot;
const pnpm = pnpmInvocation(repoRoot);
const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const temporaryDirectory = mkdtempSync(join(tmpdir(), 'provon-cloudflare-integration-'));
const stateDirectory = join(temporaryDirectory, 'wrangler-state');
const verbose = process.env.WORKER_INTEGRATION_VERBOSE === '1';
const apiKey = 'sk_provon_cloudflare_integration';
const sourceConfigs = workerValidationTargets.map((target) => target.exampleConfig);
const vars = new Map([
  ['PROVON_AUTH_SECRET', 'cloudflare-integration-auth-secret'],
  ['PROVON_AUTH_COOKIE_DOMAIN', ''],
  ['PROVON_AUTH_ORIGIN', `${baseUrl}/api`],
  ['PROVON_AUTH_TRUST_HOST', 'false'],
  ['PROVON_BASIN_SQL_API_BASE_URL', `${baseUrl}/warehouse`],
  ['PROVON_BASIN_SQL_TOKEN', 'cloudflare-integration-basin-sql-token'],
  ['PROVON_WORKBENCH_ORIGINS', baseUrl],
]);
const databaseIds: Record<string, string> = {
  PROVON_META_DB: '00000000-0000-0000-0000-000000000001',
  PROVON_METERING_DB: '00000000-0000-0000-0000-000000000002',
};
const driverTemplate = 'services/cloudflare/wrangler.integration-driver.toml';
const telemetryTemplate = 'services/cloudflare/wrangler.integration-telemetry.toml';
const integrationBindings = createIntegrationBindings(
  new Map(
    workerConfigTargets.map((target) => [
      target.name,
      parse(readFileSync(resolve(repoRoot, target.exampleConfig), 'utf8')),
    ]),
  ),
);
const generatedConfigs = materializeWorkerConfigs({
  repoRoot,
  configs: [...sourceConfigs, driverTemplate, telemetryTemplate],
  vars,
  tag: `integration.${process.pid}`,
  transform(config, sourcePath) {
    if (sourcePath === driverTemplate) {
      config.services = integrationBindings.services;
      return;
    }
    if (sourcePath === telemetryTemplate) {
      config.name = integrationBindings.telemetryWorkerName;
      return;
    }
    delete config.build;
    delete config.placement;
    for (const database of tableArray(config.d1_databases)) {
      if (typeof database.binding === 'string') {
        database.database_id = databaseIds[database.binding] ?? '';
      }
    }
    for (const namespace of tableArray(config.kv_namespaces)) {
      namespace.id = '00000000000000000000000000000001';
    }
    // Local smoke runs must observe queue consumption within seconds rather than
    // the production batching window. Both consumer deployables (the telemetry
    // pipeline and the diagnostics worker) get a fast batch timeout.
    if (isTable(config.queues)) {
      for (const consumer of tableArray(config.queues.consumers)) {
        consumer.max_batch_timeout = 1;
      }
    }
  },
});

const configFor = (name: string) =>
  generatedConfigs.paths[workerValidationTargets.findIndex((target) => target.name === name)];
const apiConfig = configFor('api');
const otlpConfig = configFor('otel');
const gatewayConfig = configFor('gateway');
const mcpConfig = configFor('mcp');
const telemetryPipelineConfig = configFor('telemetry-pipeline');
const diagnosticsConfig = configFor('diagnostics');
const maintenanceConfig = configFor('maintenance');
assert.ok(
  apiConfig &&
    otlpConfig &&
    gatewayConfig &&
    mcpConfig &&
    telemetryPipelineConfig &&
    diagnosticsConfig &&
    maintenanceConfig,
);
const driverConfig = generatedConfigs.paths[sourceConfigs.length];
const telemetryConfig = generatedConfigs.paths[sourceConfigs.length + 1];
assert.ok(driverConfig && telemetryConfig);
interface ChildExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface JsonResult {
  response: Response;
  text: string;
  body: Record<string, unknown>;
}

let child: ChildProcessByStdio<null, Readable, Readable> | undefined;
let childExit: ChildExit | undefined;
const recentLogs: string[] = [];

try {
  runWrangler([
    'd1',
    'migrations',
    'apply',
    'PROVON_META_DB',
    '--local',
    '--config',
    apiConfig,
    '--persist-to',
    stateDirectory,
  ]);
  runWrangler([
    'd1',
    'migrations',
    'apply',
    'PROVON_METERING_DB',
    '--local',
    '--config',
    apiConfig,
    '--persist-to',
    stateDirectory,
  ]);
  const seedPath = join(temporaryDirectory, 'seed.sql');
  writeFileSync(seedPath, integrationSeedSql(apiKey));
  runWrangler([
    'd1',
    'execute',
    'PROVON_META_DB',
    '--local',
    '--config',
    apiConfig,
    '--persist-to',
    stateDirectory,
    '--file',
    seedPath,
  ]);

  const args = [
    'exec',
    'wrangler',
    'dev',
    '--local',
    '--port',
    String(port),
    '--persist-to',
    stateDirectory,
    '--config',
    driverConfig,
    ...generatedConfigs.paths
      .slice(0, sourceConfigs.length)
      .flatMap((config) => ['--config', config]),
    '--config',
    telemetryConfig,
  ];
  console.log(`[cloudflare integration] $ ${pnpmCommandLine(repoRoot, args)}`);
  const runningChild = spawn(pnpm.command, [...pnpm.argsPrefix, ...args], {
    cwd: repoRoot,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = runningChild;
  runningChild.on('exit', (code, signal) => {
    childExit = { code, signal };
  });
  captureLogs(runningChild.stdout, 'stdout');
  captureLogs(runningChild.stderr, 'stderr');

  const health = await waitForJson(`${baseUrl}/healthz`, (body) => body.ok === true);
  assert.ok(Array.isArray(health.checks));
  // One health probe per HTTP endpoint the integration driver wires: api, otlp,
  // gateway, mcp, telemetry-pipeline, diagnostics, maintenance,
  // and the telemetry warehouse. Keep this in sync with the SERVICE_ENDPOINTS list in
  // services/cloudflare/src/platform/integration-driver-entry.ts.
  assert.equal(health.checks.length, 8);
  console.log('[cloudflare integration] all Worker entrypoints are healthy');

  const modelPrices = await requestJson(`${baseUrl}/api/v1/projects/local/model-prices`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  assert.equal(modelPrices.response.status, 200, modelPrices.text);
  console.log('[cloudflare integration] API resolved the seeded D1 project API key');

  const traceList = await requestJson(`${baseUrl}/api/v1/projects/local/traces?limit=10`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  assert.equal(traceList.response.status, 200, traceList.text);

  const faultConfig = await requestJson(`${baseUrl}/warehouse/__test/faults`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ queryStatus: 503 }),
  });
  assert.equal(faultConfig.response.status, 200, faultConfig.text);
  const failedTraceList = await requestJson(`${baseUrl}/api/v1/projects/local/traces?limit=10`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  assert.equal(failedTraceList.response.status, 500, failedTraceList.text);
  const resetFaults = await fetch(`${baseUrl}/warehouse/__test/faults`, {
    method: 'DELETE',
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(resetFaults.status, 204);
  console.log('[cloudflare integration] API preserved and recovered from a Basin SQL failure');

  const ingest = await requestJson(`${baseUrl}/otel/v1/traces`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(otlpTracePayload()),
  });
  assert.equal(ingest.response.status, 200, ingest.text);
  assert.equal(ingest.body.queued, true);

  const telemetryState = await waitForJson(
    `${baseUrl}/warehouse/__test/state`,
    (body) =>
      Array.isArray(body.appends) &&
      body.appends.length > 0 &&
      Array.isArray(body.queries) &&
      body.queries.length > 0,
  );
  const appends = tableArray(telemetryState.appends);
  assert.ok(
    appends.some(
      (record) =>
        record.organizationId === 'local' &&
        typeof record.rowsAppended === 'number' &&
        record.rowsAppended > 0,
    ),
  );
  console.log(
    '[cloudflare integration] OTLP traversed R2, Queue, the telemetry pipeline Worker, and the Warehouse binding',
  );
  console.log('[cloudflare integration] local Cloudflare integration completed');
} catch (error) {
  printRecentLogs();
  throw error;
} finally {
  await stopChild();
  generatedConfigs.cleanup();
  rmSync(temporaryDirectory, { recursive: true, force: true });
}

function runWrangler(args: readonly string[]): void {
  const command = ['exec', 'wrangler', ...args];
  console.log(`[cloudflare integration] $ ${pnpmCommandLine(repoRoot, command)}`);
  const result = spawnSync(pnpm.command, [...pnpm.argsPrefix, ...command], {
    cwd: repoRoot,
    env: process.env,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (result.status === 0) return;
  if (result.error) throw result.error;
  throw new Error(`Wrangler command failed with exit code ${result.status ?? 1}`);
}

async function waitForJson(
  url: string,
  accept: (body: Record<string, unknown>) => boolean,
  timeoutMs = 120_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let lastResult = 'not attempted';
  while (Date.now() < deadline) {
    if (childExit) {
      throw new Error(
        `Wrangler exited before ${url} was ready ` +
          `(code ${childExit.code ?? 'null'}, signal ${childExit.signal ?? 'none'})`,
      );
    }
    try {
      const result = await requestJson(url);
      lastResult = `HTTP ${result.response.status}: ${result.text.slice(0, 240)}`;
      if (result.response.ok && accept(result.body)) return result.body;
    } catch (error) {
      lastResult = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url}. Last result: ${lastResult}`);
}

async function requestJson(url: string, init: RequestInit = {}): Promise<JsonResult> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text) as unknown;
    body = isTable(parsed) ? parsed : {};
  } catch {
    body = {};
  }
  return { response, text, body };
}

function integrationSeedSql(secretKey: string): string {
  const now = Date.now();
  const capabilities = JSON.stringify([
    'telemetry:ingest',
    'telemetry:read',
    'gateway:invoke',
    'model-pricing:read',
    'workspace:read',
  ]);
  const hashedSecret = createHash('sha256').update(secretKey).digest('base64url');
  return `
PRAGMA foreign_keys = ON;
INSERT INTO organizations
  (id, slug, name, kind, created_at, updated_at, deleted_at)
VALUES
  ('local', 'local', 'Cloudflare integration', 'standard', ${now}, ${now}, NULL);
INSERT INTO projects
  (id, org_id, slug, name, description, raw_payload_retention_days, archive_enabled,
   default_dashboard_id, activated_at, created_at, updated_at, deleted_at)
VALUES
  ('local', 'local', 'local', 'Cloudflare integration', '', 30, 1,
   NULL, ${now}, ${now}, ${now}, NULL);
INSERT INTO api_keys
  (id, org_id, project_id, capabilities, hashed_secret_key, display_secret_key,
   note, created_by_user_id, created_at, last_used_at, revoked_at)
VALUES
  ('api_key_cloudflare_integration', 'local', 'local',
   ${sqlString(capabilities)}, ${sqlString(hashedSecret)}, 'sk_provon_cl...tion',
   'Cloudflare integration test', NULL, ${now}, NULL, NULL);
`;
}

function otlpTracePayload() {
  const start = BigInt(Date.now()) * 1_000_000n;
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            {
              key: 'service.name',
              value: { stringValue: 'provon-cloudflare-integration' },
            },
          ],
        },
        scopeSpans: [
          {
            scope: { name: 'provon.integration' },
            spans: [
              {
                traceId: '11111111111111111111111111111111',
                spanId: '2222222222222222',
                name: 'cloudflare-local-integration',
                kind: 1,
                startTimeUnixNano: String(start),
                endTimeUnixNano: String(start + 1_000_000n),
                attributes: [],
                status: { code: 1 },
              },
            ],
          },
        ],
      },
    ],
  };
}

function captureLogs(stream: Readable, source: 'stdout' | 'stderr'): void {
  stream.setEncoding('utf8');
  let buffered = '';
  stream.on('data', (chunk) => {
    if (verbose) {
      const output = source === 'stderr' ? process.stderr : process.stdout;
      output.write(chunk);
    }
    buffered += chunk;
    const lines = buffered.split(/\r?\n/);
    buffered = lines.pop() ?? '';
    for (const line of lines) rememberLog(`[${source}] ${line}`);
  });
  stream.on('end', () => {
    if (buffered) rememberLog(`[${source}] ${buffered}`);
  });
}

function rememberLog(line: string): void {
  recentLogs.push(line);
  if (recentLogs.length > 200) recentLogs.shift();
}

function printRecentLogs(): void {
  if (recentLogs.length === 0) return;
  console.error('\nRecent Wrangler logs:');
  for (const line of recentLogs) console.error(line);
}

async function stopChild(): Promise<void> {
  if (!child || childExit) return;
  child.kill('SIGTERM');
  const deadline = Date.now() + 5_000;
  while (!childExit && Date.now() < deadline) await sleep(50);
  if (!childExit) child.kill('SIGKILL');
}

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const selected = address.port;
  await new Promise<void>((resolveClose, reject) =>
    server.close((error) => (error ? reject(error) : resolveClose())),
  );
  return selected;
}

function sqlString(value: unknown): string {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function tableArray(value: unknown): TomlTable[] {
  return Array.isArray(value) ? value.filter(isTable) : [];
}

function isTable(value: unknown): value is TomlTable {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
