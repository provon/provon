import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const runPs = promisify(execFile);
/** How far an OS-reported process start may sit from the recorded timestamp. */
const PROCESS_START_TOLERANCE_MS = 15_000;

export interface RunnerProfileState {
  organizationId: string;
  /** Agent catalog id → registered runner id. */
  runners: Record<string, string>;
}

export interface TaskRunnerState {
  version: 1;
  deviceId: string;
  deviceName: string;
  pid: number;
  entry: string;
  cliVersion: string;
  startedAt: number;
  profiles: Record<string, RunnerProfileState>;
}

export interface RunnerKeyRecord {
  keyId: string;
  apiKey: string;
  name: string;
  organizationId: string;
  apiUrl: string;
  capabilities?: string[];
  /** Narrow key handed to agent processes: guard, telemetry, memory and check reads only. */
  agentKeyId?: string;
  agentApiKey?: string;
  agentCapabilities?: string[];
}

export interface RunnerKeyStore {
  version: 1;
  keys: Record<string, RunnerKeyRecord>;
}

export interface ActiveTaskRecord {
  runId: string;
  projectId: string;
  /** Claim attempt this process is executing; stale attempt reports are rejected. */
  attempt: number;
  runnerId: string;
  agent: string;
  workspaceDir: string;
  pid: number | null;
  /** Wall-clock time the recorded pid was spawned; guards against PID reuse. */
  pidStartedAt?: number;
  startedAt: number;
}

export interface RunnerPaths {
  dir: string;
  state: string;
  keys: string;
  pid: string;
  log: string;
  activeTasks: string;
  tasks: string;
}

/**
 * Runner state lives beside the CLI config that started it, so a desktop
 * bundled CLI (whose `PROVON_CONFIG_FILE` lives in the desktop's data
 * directory) and the terminal launcher that points at the same config share
 * one daemon state instead of starting two.
 */
export function runnerPaths(env: Record<string, string | undefined>): RunnerPaths {
  const explicit = env['PROVON_RUNNER_DIR']?.trim();
  let dir: string;
  if (explicit) {
    dir = explicit;
  } else {
    const configFile = env['PROVON_CONFIG_FILE']?.trim();
    if (configFile) {
      dir = join(dirname(configFile), 'runner');
    } else {
      const xdg = env['XDG_CONFIG_HOME']?.trim();
      dir = xdg
        ? join(xdg, 'provon', 'runner')
        : join(env['HOME'] ?? homedir(), '.config', 'provon', 'runner');
    }
  }
  return {
    dir,
    state: join(dir, 'state.json'),
    keys: join(dir, 'keys.json'),
    pid: join(dir, 'runner.pid'),
    log: join(dir, 'runner.log'),
    activeTasks: join(dir, 'active-tasks.json'),
    tasks: join(dir, 'tasks'),
  };
}

export async function ensureRunnerDirs(paths: RunnerPaths): Promise<void> {
  await mkdir(paths.dir, { recursive: true, mode: 0o700 });
  await mkdir(paths.tasks, { recursive: true, mode: 0o700 });
}

export async function readJsonFile<T>(file: string): Promise<T | null> {
  try {
    const raw = await readFile(file, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeJsonFile(file: string, value: unknown, mode = 0o600): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode });
  await rename(temp, file);
}

export async function removeFile(file: string): Promise<void> {
  await rm(file, { force: true });
}

export async function appendLogLine(file: string, message: string): Promise<void> {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    await appendFile(file, line, { mode: 0o600 });
  } catch {
    // A logging failure must never take the runner down.
  }
}

export async function readLogTail(file: string, lines: number): Promise<string> {
  const raw = await readFile(file, 'utf8').catch(() => '');
  if (!raw) return '';
  const all = raw.split('\n');
  if (all.length > 0 && all[all.length - 1] === '') all.pop();
  return all.slice(Math.max(0, all.length - lines)).join('\n');
}

/** Last message the host appended to its log, skipping non-host output such as a CLI error envelope. */
export async function readLastLogMessage(file: string): Promise<string | null> {
  const raw = await readFile(file, 'utf8').catch(() => '');
  if (!raw) return null;
  const lines = raw.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z (.+)$/.exec(lines[index] ?? '');
    if (match) return match[1] ?? null;
  }
  return null;
}

export function readRunnerState(paths: RunnerPaths): Promise<TaskRunnerState | null> {
  return readJsonFile<TaskRunnerState>(paths.state);
}

export function writeRunnerState(paths: RunnerPaths, state: TaskRunnerState): Promise<void> {
  return writeJsonFile(paths.state, state);
}

export function readRunnerKeys(paths: RunnerPaths): Promise<RunnerKeyStore> {
  return readJsonFile<RunnerKeyStore>(paths.keys).then((store) =>
    store?.version === 1 && store.keys ? store : { version: 1, keys: {} },
  );
}

export function writeRunnerKeys(paths: RunnerPaths, store: RunnerKeyStore): Promise<void> {
  return writeJsonFile(paths.keys, store);
}

export function readActiveTasks(paths: RunnerPaths): Promise<ActiveTaskRecord[]> {
  return readJsonFile<ActiveTaskRecord[]>(paths.activeTasks).then((tasks) =>
    Array.isArray(tasks) ? tasks : [],
  );
}

export function writeActiveTasks(
  paths: RunnerPaths,
  tasks: readonly ActiveTaskRecord[],
): Promise<void> {
  return writeJsonFile(paths.activeTasks, tasks);
}

export interface RunnerPidRecord {
  pid: number;
  entry: string;
  cliVersion: string;
  startedAt: number;
}

export function readPidRecord(paths: RunnerPaths): Promise<RunnerPidRecord | null> {
  return readJsonFile<RunnerPidRecord>(paths.pid);
}

export function writePidRecord(paths: RunnerPaths, record: RunnerPidRecord): Promise<void> {
  return writeJsonFile(paths.pid, record);
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function parseElapsedSeconds(text: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!match) return null;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  return days * 86_400 + hours * 3_600 + minutes * 60 + seconds;
}

/** OS-reported start time of a live process, or null when it cannot be probed. */
export async function processStartTime(pid: number): Promise<number | null> {
  if (process.platform === 'win32') return null;
  try {
    const { stdout } = await runPs('ps', ['-p', String(pid), '-o', 'etime='], {
      timeout: 5_000,
    });
    const elapsed = parseElapsedSeconds(stdout);
    return elapsed === null ? null : Date.now() - elapsed * 1_000;
  } catch {
    return null;
  }
}

/**
 * Whether `pid` is alive and is the process recorded at `startedAt`. A pid
 * alone is not identity: after a crash or reboot the number may belong to an
 * unrelated process. Platforms without an OS start-time probe fall back to
 * liveness only.
 */
export async function isRecordedProcess(
  pid: number,
  startedAt: number | undefined,
): Promise<boolean> {
  if (!isProcessAlive(pid) || startedAt === undefined) return false;
  const started = await processStartTime(pid);
  if (started === null) return process.platform === 'win32';
  return Math.abs(started - startedAt) <= PROCESS_START_TOLERANCE_MS;
}

/** Whether a live runner process is recorded for this state directory. */
export async function liveRunnerProcess(
  paths: RunnerPaths,
): Promise<{ record: RunnerPidRecord; state: TaskRunnerState | null } | null> {
  const record = await readPidRecord(paths);
  if (!record || !(await isRecordedProcess(record.pid, record.startedAt))) return null;
  return { record, state: await readRunnerState(paths) };
}

/** Persist a stable local identity even before the first runner registration. */
export async function ensureRunnerDeviceIdentity(
  paths: RunnerPaths,
  env: Record<string, string | undefined>,
  deviceNameOverride?: string,
): Promise<{ deviceId: string; deviceName: string }> {
  const state = await readRunnerState(paths);
  const identity = deviceIdentity(env, state, deviceNameOverride);
  if (!state) {
    await writeRunnerState(paths, {
      version: 1,
      ...identity,
      pid: 0,
      entry: '',
      cliVersion: '',
      startedAt: 0,
      profiles: {},
    });
  } else if (state.deviceId !== identity.deviceId || state.deviceName !== identity.deviceName) {
    await writeRunnerState(paths, { ...state, ...identity });
  }
  return identity;
}

export function deviceIdentity(
  env: Record<string, string | undefined>,
  state: TaskRunnerState | null,
  deviceNameOverride?: string,
): { deviceId: string; deviceName: string } {
  const deviceId = state?.deviceId ?? randomUUID();
  const deviceName =
    deviceNameOverride?.trim() ||
    env['PROVON_RUNNER_DEVICE_NAME']?.trim() ||
    state?.deviceName ||
    hostname();
  return { deviceId, deviceName };
}
