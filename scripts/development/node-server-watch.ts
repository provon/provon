#!/usr/bin/env node
import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { pnpmInvocation } from '../tooling/pnpm.js';
import { repositoryRoot } from '../tooling/repository.js';

const rootDir = repositoryRoot;
const pnpm = pnpmInvocation(rootDir);
const serverDir = join(rootDir, 'services/node-server');
const defaultLocalDataRoot = join(rootDir, '.provon');
const defaultLocalDataDir = join(defaultLocalDataRoot, 'data');
const defaultMetaDbUrl = `libsql:${join(defaultLocalDataDir, 'meta.db')}`;
const defaultMeteringDbUrl = `libsql:${join(defaultLocalDataDir, 'metering.db')}`;
const defaultTelemetryDbUrl = `duckdb:${join(defaultLocalDataDir, 'telemetry.duckdb')}`;
const defaultBlobDir = join(defaultLocalDataRoot, 'blobs');
const requireFromNodeServer = createRequire(join(serverDir, 'package.json'));
const devArgs = process.argv.slice(2);
const restartDelayMs = Number.parseInt(process.env.PROVON_DEV_RESTART_DELAY_MS ?? '600', 10);

interface DevOptions {
  port?: string;
  apiPort?: string;
  host?: string;
  dataDir?: string;
  dbUrl?: string;
  dbAuthToken?: string;
  telemetryDbUrl?: string;
  jobsDbUrl?: string;
  meteringDbUrl?: string;
  blobDir?: string;
}

interface DevConfig {
  host: string;
  uiPort: number;
  apiPort: number;
  apiOrigin: string;
  serverEnv: NodeJS.ProcessEnv;
  workbenchEnv: NodeJS.ProcessEnv;
}

interface DuckDbConnection {
  closeSync(): void;
}

interface DuckDbInstance {
  connect(): Promise<DuckDbConnection>;
  closeSync(): void;
}

interface DuckDbModule {
  DuckDBInstance: {
    create(path: string): Promise<DuckDbInstance>;
  };
}

const expectedExits = new WeakSet<ChildProcess>();
const UNEXPECTED_EXIT_WINDOW_MS = 60_000;
const MAX_UNEXPECTED_RESTARTS = 5;
let unexpectedExits: number[] = [];
let compiler: ChildProcess | undefined;
let server: ChildProcess | undefined;
let workbench: ChildProcess | undefined;
let shuttingDown = false;
let restartTimer: NodeJS.Timeout | undefined;
let restartChain: Promise<void> = Promise.resolve();
let devConfig: DevConfig;

function log(message: string): void {
  process.stderr.write(`[provon dev] ${message}\n`);
}

function spawnPnpm(args: readonly string[], options: SpawnOptions = {}): ChildProcess {
  return spawn(pnpm.command, [...pnpm.argsPrefix, ...args], {
    cwd: rootDir,
    env: process.env,
    stdio: 'inherit',
    ...options,
  });
}

function runPnpm(args: readonly string[], options: SpawnOptions = {}): Promise<void> {
  return new Promise<void>((resolvePromise, reject) => {
    const child = spawnPnpm(args, options);
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      reject(new Error(`pnpm ${args.join(' ')} exited with ${signal ?? code}`));
    });
  });
}

function parseDevArgs(args: readonly string[]): DevOptions {
  const options: DevOptions = {};

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--') continue;
    const [name, inlineValue] = arg.includes('=') ? arg.split(/=(.*)/s, 2) : [arg, undefined];
    if (!name) throw new Error(`Invalid option: ${arg}`);
    if (!name.startsWith('--')) throw new Error(`Unexpected positional argument: ${arg}`);

    const value = inlineValue ?? args[++index];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for ${name}`);
    }

    switch (name) {
      case '--port':
        options.port = value;
        break;
      case '--api-port':
        options.apiPort = value;
        break;
      case '--host':
        options.host = value;
        break;
      case '--data-dir':
        options.dataDir = value;
        break;
      case '--db':
        options.dbUrl = value;
        break;
      case '--db-auth-token':
        options.dbAuthToken = value;
        break;
      case '--telemetry-db':
        options.telemetryDbUrl = value;
        break;
      case '--jobs-db':
        options.jobsDbUrl = value;
        break;
      case '--metering-db':
        options.meteringDbUrl = value;
        break;
      case '--blob-dir':
        options.blobDir = value;
        break;
      default:
        throw new Error(`Unknown option: ${name}`);
    }
  }

  return options;
}

interface ForcedPorts {
  uiPort: number;
  apiPort: number;
}

function resolveDevConfig(options: DevOptions, forcedPorts?: ForcedPorts): DevConfig {
  const host = options.host ?? process.env.PROVON_HTTP_HOST ?? '127.0.0.1';
  const uiPort =
    forcedPorts?.uiPort ??
    parsePort(options.port ?? process.env.PROVON_HTTP_PORT ?? '3000', 'Workbench port');
  const apiPort =
    forcedPorts?.apiPort ??
    parsePort(options.apiPort ?? process.env.PROVON_DEV_API_PORT ?? String(uiPort + 1), 'API port');
  if (apiPort === uiPort) throw new Error('Workbench and API development ports must differ');

  const connectHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const apiOrigin = `http://${connectHost}:${apiPort}`;
  const workbenchOrigin = `http://${connectHost}:${uiPort}`;
  const configuredWorkbenchOrigins = process.env.PROVON_WORKBENCH_ORIGINS?.trim();
  const workbenchOrigins = configuredWorkbenchOrigins
    ? `${configuredWorkbenchOrigins},${workbenchOrigin}`
    : workbenchOrigin;
  // One directory isolates every local database and blob. Without it, a second
  // `pnpm dev` stack shares jobs and metering with the first, and background
  // workers process records against the wrong metadata database.
  const dataDir = options.dataDir ? resolve(rootDir, options.dataDir) : null;
  const dataUrl = (scheme: 'libsql' | 'duckdb', file: string): string =>
    `${scheme}:${join(dataDir!, file)}`;
  const resolvedMetaDbUrl =
    options.dbUrl ??
    (dataDir ? dataUrl('libsql', 'meta.db') : (process.env.PROVON_META_DB_URL ?? defaultMetaDbUrl));
  const resolvedMeteringDbUrl =
    options.meteringDbUrl ??
    (dataDir
      ? dataUrl('libsql', 'metering.db')
      : (process.env.PROVON_METERING_DB_URL ?? defaultMeteringDbUrl));
  const resolvedTelemetryDbUrl =
    options.telemetryDbUrl ??
    (dataDir
      ? dataUrl('duckdb', 'telemetry.duckdb')
      : (process.env.PROVON_TELEMETRY_DB_URL ?? defaultTelemetryDbUrl));
  const resolvedJobsDbUrl =
    options.jobsDbUrl ?? (dataDir ? dataUrl('libsql', 'jobs.db') : process.env.PROVON_JOBS_DB_URL);
  const resolvedBlobDir =
    options.blobDir ??
    (dataDir ? join(dataDir, 'blobs') : (process.env.PROVON_BLOBS_DIR ?? defaultBlobDir));
  const baseEnv = {
    ...process.env,
    PROVON_META_DB_URL: normalizeRootRelativeUrlPath(resolvedMetaDbUrl, 'libsql:'),
    PROVON_METERING_DB_URL: normalizeRootRelativeUrlPath(resolvedMeteringDbUrl, 'libsql:'),
    ...(options.dbAuthToken !== undefined
      ? { PROVON_META_DB_AUTH_TOKEN: options.dbAuthToken }
      : {}),
    PROVON_TELEMETRY_DB_URL: normalizeRootRelativeUrlPath(resolvedTelemetryDbUrl, 'duckdb:'),
    PROVON_BLOBS_DIR: normalizeRootRelativePath(resolvedBlobDir),
    ...(resolvedJobsDbUrl
      ? { PROVON_JOBS_DB_URL: normalizeRootRelativeUrlPath(resolvedJobsDbUrl, 'libsql:') }
      : {}),
  };

  return {
    host,
    uiPort,
    apiPort,
    apiOrigin,
    serverEnv: {
      ...baseEnv,
      NODE_ENV: 'development',
      PROVON_HTTP_HOST: host,
      PROVON_HTTP_PORT: String(apiPort),
      PROVON_SERVE_WORKBENCH: '0',
      PROVON_WORKBENCH_ORIGINS: workbenchOrigins,
      PROVON_APP_URL: process.env.PROVON_APP_URL?.trim() || workbenchOrigin,
    },
    workbenchEnv: {
      ...baseEnv,
      NODE_ENV: 'development',
      PROVON_API_ORIGIN: apiOrigin,
    },
  };
}

function normalizeRootRelativeUrlPath(value: string, scheme: string): string {
  if (!value?.startsWith(scheme)) return value;
  const path = value.slice(scheme.length);
  if (!path || path.includes('://') || path.startsWith('/')) return value;
  return `${scheme}${resolve(rootDir, path)}`;
}

function normalizeRootRelativePath(value: string): string {
  if (!value || value.startsWith('/')) return value;
  return resolve(rootDir, value);
}

function parsePort(value: string, label: string): number {
  const port = Number.parseInt(value, 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`${label} must be a TCP port, got ${value}`);
  }
  return port;
}

interface PortOccupant {
  pid: number;
  command: string;
}

interface PortConflict {
  label: string;
  host: string;
  port: number;
  occupants: PortOccupant[];
}

type ConflictAction = 'kill' | 'new' | 'exit';

async function probePort(host: string, port: number): Promise<boolean> {
  return new Promise<boolean>((resolvePromise, reject) => {
    const socket = createNetServer();
    socket.once('error', (error) => {
      try {
        socket.close();
      } catch {
        /* the socket never started listening */
      }
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
        resolvePromise(false);
        return;
      }
      reject(error);
    });
    socket.once('listening', () => {
      socket.close(() => resolvePromise(true));
    });
    socket.listen({ host, port });
  });
}

function execFileAsync(command: string, args: readonly string[]): Promise<{ stdout: string }> {
  return new Promise((resolvePromise, reject) => {
    execFile(command, args, { encoding: 'utf8' }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      resolvePromise({ stdout });
    });
  });
}

async function findPortOccupants(port: number): Promise<PortOccupant[]> {
  try {
    const { stdout } = await execFileAsync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN']);
    return stdout
      .split(/\r?\n/)
      .slice(1)
      .map((line) => line.trim().split(/\s+/))
      .filter((columns) => columns.length >= 2 && columns[0] !== '')
      .map((columns) => ({ command: columns[0]!, pid: Number.parseInt(columns[1]!, 10) }))
      .filter((occupant) => Number.isInteger(occupant.pid) && occupant.pid > 0);
  } catch {
    return [];
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function killPid(pid: number): Promise<void> {
  const sendSignal = (signal: NodeJS.Signals): void => {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  };
  sendSignal('SIGTERM');
  for (let waited = 0; waited < 3_000 && processAlive(pid); waited += 100) {
    await delay(100);
  }
  if (processAlive(pid)) sendSignal('SIGKILL');
}

async function findFreePort(host: string, startPort: number): Promise<number> {
  for (let port = startPort; port <= 65_535; port += 1) {
    if (await probePort(host, port)) return port;
  }
  throw new Error(`No free TCP port available on ${host} starting at ${startPort}`);
}

function askQuestion(question: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.once('SIGINT', () => {
      rl.close();
      reject(new Error('Interrupted'));
    });
    rl.question(question, (answer) => {
      rl.close();
      resolvePromise(answer.trim());
    });
  });
}

async function askConflictAction(conflicts: PortConflict[]): Promise<ConflictAction> {
  log('');
  log('The following local development ports are already in use:');
  for (const conflict of conflicts) {
    const who = conflict.occupants.length
      ? conflict.occupants.map((occupant) => `PID ${occupant.pid} (${occupant.command})`).join(', ')
      : 'an unknown process';
    log(`  - ${conflict.label} ${conflict.host}:${conflict.port} is occupied by ${who}`);
  }
  log('');
  log('What do you want to do?');
  log('  1) Kill the occupying process(es) and start');
  log('  2) Pick new free ports and start');
  log('  3) Exit');

  for (;;) {
    const answer = (await askQuestion('Choose [1/2/3]: ')).toLowerCase();
    if (answer === '1' || answer === 'kill') return 'kill';
    if (answer === '2' || answer === 'new') return 'new';
    if (answer === '3' || answer === 'exit' || answer === 'q' || answer === 'quit') return 'exit';
  }
}

async function resolvePortConflicts(options: DevOptions, config: DevConfig): Promise<DevConfig> {
  const probe = async (port: number, label: string): Promise<PortConflict | null> => {
    if (await probePort(config.host, port)) return null;
    return { label, host: config.host, port, occupants: await findPortOccupants(port) };
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const conflicts = (
      await Promise.all([probe(config.uiPort, 'Workbench port'), probe(config.apiPort, 'API port')])
    ).filter((conflict): conflict is PortConflict => conflict !== null);

    if (conflicts.length === 0) return config;

    if (!process.stdin.isTTY) {
      for (const conflict of conflicts) {
        throw new Error(`${conflict.label} ${conflict.host}:${conflict.port} is already in use`);
      }
    }

    const action = await askConflictAction(conflicts);
    if (action === 'exit') {
      await shutdown(1);
    }

    if (action === 'kill') {
      const pids = [
        ...new Set(conflicts.flatMap((conflict) => conflict.occupants.map((o) => o.pid))),
      ];
      if (pids.length === 0) {
        log('Could not identify the occupying process; choose option 2 to use new free ports.');
        continue;
      }
      for (const pid of pids) {
        log(`terminating process occupying the port (PID ${pid})`);
        await killPid(pid);
      }
      continue;
    }

    const workbenchConflict = conflicts.some((conflict) => conflict.label === 'Workbench port');
    const apiConflict = conflicts.some((conflict) => conflict.label === 'API port');
    const uiPort = workbenchConflict
      ? await findFreePort(config.host, config.uiPort + 1)
      : config.uiPort;
    let apiPort = apiConflict
      ? await findFreePort(config.host, config.apiPort + 1)
      : config.apiPort;
    if (apiPort === uiPort) apiPort = await findFreePort(config.host, apiPort + 1);
    log(`using Workbench port ${uiPort} and API port ${apiPort}`);
    return resolveDevConfig(options, { uiPort, apiPort });
  }

  throw new Error('The required ports are still in use after resolving the conflict');
}

async function checkLocalDuckDbAvailable(env: NodeJS.ProcessEnv): Promise<void> {
  const url = env.PROVON_TELEMETRY_DB_URL;
  if (!url?.startsWith('duckdb:')) return;

  const rawPath = url.slice('duckdb:'.length);
  if (!rawPath || rawPath === ':memory:' || rawPath.startsWith('file:')) return;

  const databasePath = rawPath.startsWith('/') ? rawPath : resolve(rootDir, rawPath);
  let instance: DuckDbInstance | undefined;
  let connection: DuckDbConnection | undefined;
  try {
    const duckdbModuleUrl = pathToFileURL(requireFromNodeServer.resolve('@duckdb/node-api')).href;
    const { DuckDBInstance } = (await import(duckdbModuleUrl)) as DuckDbModule;
    await mkdir(dirname(databasePath), { recursive: true });
    instance = await DuckDBInstance.create(databasePath);
    connection = await instance.connect();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/lock|Conflicting lock/i.test(detail)) {
      throw new Error(`DuckDB file is already in use: ${databasePath}`);
    }
    throw error;
  } finally {
    connection?.closeSync();
    instance?.closeSync();
  }
}

async function initializeDuckDbTelemetrySchema(config: DevConfig): Promise<void> {
  if (!config.serverEnv.PROVON_TELEMETRY_DB_URL) return;
  log('initializing DuckDB telemetry schema');
  await runPnpm(['duckdb:init'], { env: config.serverEnv });
}

function startCompilerWatch(): void {
  let pendingSourceChange = false;
  let stdoutRemainder = '';
  let stderrRemainder = '';

  compiler = spawnPnpm(
    ['--dir', serverDir, 'exec', 'tsc', '-b', '--watch', '--preserveWatchOutput'],
    {
      cwd: serverDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  const handleCompilerLine = (line: string): void => {
    if (/File change detected\. Starting incremental compilation/i.test(line)) {
      pendingSourceChange = true;
      return;
    }

    const result = line.match(/Found (\d+) errors?\. Watching for file changes\./i);
    if (!result || !pendingSourceChange) return;
    pendingSourceChange = false;

    const errorCount = Number.parseInt(result[1]!, 10);
    if (errorCount === 0) {
      scheduleServerRestart('successful TypeScript compilation');
    } else {
      log(`TypeScript compilation has ${errorCount} errors; keeping the last API server`);
    }
  };

  const pipeAndParse = (
    chunk: Buffer,
    stream: NodeJS.WritableStream,
    remainder: string,
  ): string => {
    stream.write(chunk);
    const lines = (remainder + chunk.toString('utf8')).split(/\r?\n/);
    const nextRemainder = lines.pop() ?? '';
    for (const line of lines) handleCompilerLine(line);
    return nextRemainder;
  };

  compiler.stdout?.on('data', (chunk) => {
    stdoutRemainder = pipeAndParse(chunk, process.stdout, stdoutRemainder);
  });
  compiler.stderr?.on('data', (chunk) => {
    stderrRemainder = pipeAndParse(chunk, process.stderr, stderrRemainder);
  });
}

function startServer(): void {
  server = spawn(process.execPath, [join(serverDir, 'dist/bin.js')], {
    cwd: rootDir,
    env: devConfig.serverEnv,
    stdio: 'inherit',
  });

  const child = server;
  child.once('exit', (code, signal) => {
    if (server === child) server = undefined;
    if (shuttingDown) return;
    log(`API server exited with ${signal ?? code}`);
    // A crash must not leave the stack without an API. Restarts requested by the
    // watcher itself are recorded in `expectedExits` and must not loop.
    if (expectedExits.has(child)) return;
    const now = Date.now();
    unexpectedExits = unexpectedExits.filter((at) => now - at < UNEXPECTED_EXIT_WINDOW_MS);
    unexpectedExits.push(now);
    if (unexpectedExits.length > MAX_UNEXPECTED_RESTARTS) {
      log('API server keeps exiting; automatic restarts are paused until you rerun `pnpm dev`');
      return;
    }
    scheduleServerRestart('an unexpected API server exit');
  });
}

function startWorkbench(): void {
  workbench = spawnPnpm(
    [
      '--filter',
      '@provon/node-server',
      'run',
      'dev:workbench',
      '--host',
      devConfig.host,
      '--port',
      String(devConfig.uiPort),
      '--strictPort',
    ],
    { env: devConfig.workbenchEnv },
  );
  workbench.once('exit', (code, signal) => {
    workbench = undefined;
    if (!shuttingDown) {
      log(`Workbench dev server exited with ${signal ?? code}`);
      void shutdown(code === 0 ? 0 : (code ?? 1));
    }
  });
}

function scheduleServerRestart(reason: string): void {
  if (shuttingDown) return;
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartChain = restartChain
      .then(() => restartServer(reason))
      .catch((error) => log(error instanceof Error ? error.message : String(error)));
  }, restartDelayMs);
}

async function restartServer(reason: string): Promise<void> {
  if (shuttingDown) return;
  log(`restarting API server after ${reason}`);
  const oldServer = server;
  server = undefined;
  await killChild(oldServer);
  startServer();
}

function killChild(
  child: ChildProcess | undefined,
  signal: NodeJS.Signals = 'SIGTERM',
): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  expectedExits.add(child);
  return new Promise<void>((resolvePromise) => {
    const timeout = setTimeout(() => child.kill('SIGKILL'), 3_000);
    child.once('exit', () => {
      clearTimeout(timeout);
      resolvePromise();
    });
    child.kill(signal);
  });
}

async function shutdown(exitCode: number): Promise<never> {
  if (shuttingDown) return new Promise<never>(() => {});
  shuttingDown = true;
  clearTimeout(restartTimer);
  await Promise.all([killChild(server), killChild(compiler), killChild(workbench)]);
  process.exit(exitCode);
}

process.once('SIGINT', () => void shutdown(0));
process.once('SIGTERM', () => void shutdown(0));

try {
  const options = parseDevArgs(devArgs);
  devConfig = resolveDevConfig(options);
  log('checking local development resources');
  devConfig = await resolvePortConflicts(options, devConfig);
  await checkLocalDuckDbAvailable(devConfig.serverEnv);
  await initializeDuckDbTelemetrySchema(devConfig);
  log('building Node server dependency graph once');
  await runPnpm(['--filter', '@provon/node-server', 'run', 'build:runtime'], {
    env: devConfig.serverEnv,
  });
  startCompilerWatch();
  startServer();
  startWorkbench();
  log(`Workbench ${devConfig.host}:${devConfig.uiPort} -> API ${devConfig.apiOrigin}`);
} catch (error) {
  log(error instanceof Error ? error.message : String(error));
  await shutdown(1);
}
