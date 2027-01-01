import { spawn } from 'node:child_process';
import { open, readFile } from 'node:fs/promises';
import { Command } from 'commander';
import { CliCommandInputError, CliConfigError, errorMessage } from '../cli-errors.js';
import type { CliRuntime, GlobalOptions } from '../cli-runtime.js';
import { configureCommandIo, runCommandAction, runLongRunningAction } from '../command-action.js';
import { writeSuccess } from '../output.js';
import { parsePositiveInteger } from '../parsing.js';
import { readCliVersion } from '../package-version.js';
import {
  runTaskRunner,
  runnerAgentSelection,
  runnerStateMatchesSelection,
} from '../task-runner/runner.js';
import {
  ensureRunnerDeviceIdentity,
  ensureRunnerDirs,
  isRecordedProcess,
  liveRunnerProcess,
  readActiveTasks,
  readLastLogMessage,
  readLogTail,
  readPidRecord,
  readRunnerState,
  removeFile,
  runnerPaths,
  type RunnerPaths,
} from '../task-runner/state.js';

interface RunnerCommandOptions {
  foreground?: boolean;
  profile?: string[];
  agents?: string;
  deviceName?: string;
  org?: string;
}

interface RunnerLogsOptions {
  lines?: number;
  follow?: boolean;
}

const STOP_GRACE_MS = 10_000;
const START_READY_TIMEOUT_MS = 10_000;
const LOG_FOLLOW_INTERVAL_MS = 500;

export function registerRunnerCommands(program: Command, runtime: CliRuntime): void {
  const group = new Command('runner').description(
    'Run Workbench tasks with agents on this machine.',
  );
  configureCommandIo(group, runtime);

  group.addCommand(createStartCommand(runtime));
  group.addCommand(createRunCommand(runtime));
  group.addCommand(createStopCommand(runtime));
  group.addCommand(createStatusCommand(runtime));
  group.addCommand(createLogsCommand(runtime));
  program.addCommand(group);
}

function addRunnerOptions(command: Command): Command {
  return command
    .option(
      '--profile <name>',
      'auth profile to serve (repeatable; default: all profiles)',
      collect,
      [],
    )
    .option(
      '--agents <list>',
      'comma-separated agent ids to serve (default: agents connected to the organization)',
    )
    .option('--device-name <name>', 'device name shown in the Workbench (default: hostname)')
    .option('--org <id>', 'organization id override for every served profile');
}

function createStartCommand(runtime: CliRuntime): Command {
  const start = addRunnerOptions(
    new Command('start').description('Start the local task runner in the background.'),
  ).option('--foreground', 'run in the foreground instead of detaching');
  start.action((options: RunnerCommandOptions) => {
    const launch = resolveRunnerLaunch(start, options);
    if (options.foreground) {
      return runRunnerInForeground(runtime, launch, true);
    }
    return runCommandAction(runtime, async () => {
      const paths = runnerPaths(runtime.env);
      await ensureRunnerDirs(paths);
      const version = await readCliVersion();
      const entry = process.argv[1] ?? '';
      const live = await liveRunnerProcess(paths);
      if (live) {
        if (live.record.cliVersion === version && live.record.entry === entry) {
          const state = await readRunnerState(paths);
          const selection = await runnerAgentSelection({
            runtime,
            ...(launch.profiles.length > 0 ? { profileNames: launch.profiles } : {}),
            ...(launch.agentIds ? { agentIds: launch.agentIds } : {}),
            ...(launch.organizationId ? { organizationIdOverride: launch.organizationId } : {}),
          }).catch(() => null);
          if (runnerStateMatchesSelection(state, selection)) {
            writeSuccess(runtime, {
              started: false,
              alreadyRunning: true,
              pid: live.record.pid,
              stateDir: paths.dir,
              logPath: paths.log,
            });
            return;
          }
          if ((await readActiveTasks(paths)).length > 0) {
            writeSuccess(
              runtime,
              {
                started: false,
                alreadyRunning: true,
                pid: live.record.pid,
                stateDir: paths.dir,
                logPath: paths.log,
              },
              {
                warnings: [
                  'Connected agents changed, but the task runner has active tasks. Restart it after they finish to serve the new connections.',
                ],
              },
            );
            return;
          }
          // Connected agents changed since this runner started; restart it so
          // newly connected agents get a runner slot and removed ones stop.
        }
        // Restart with the new CLI if the executable changed.
        await stopRunnerProcess(paths);
      }
      const started = await spawnDetachedRunner(runtime, paths, launch);
      writeSuccess(
        runtime,
        {
          started: true,
          alreadyRunning: false,
          pid: started.pid,
          stateDir: paths.dir,
          logPath: paths.log,
        },
        started.ready
          ? {}
          : {
              warnings: [
                'The task runner is still starting; run "provon runner status" to confirm it registered.',
              ],
            },
      );
    });
  });
  return start;
}

function createRunCommand(runtime: CliRuntime): Command {
  const run = addRunnerOptions(
    new Command('run')
      .description('Run the local task runner in the foreground.')
      .addHelpText(
        'after',
        '\nUse this command with a process supervisor, or to keep the runner attached to your shell.',
      ),
  );
  run.action((options: RunnerCommandOptions) =>
    runRunnerInForeground(runtime, resolveRunnerLaunch(run, options), false),
  );
  return run;
}

function createStopCommand(runtime: CliRuntime): Command {
  const stop = new Command('stop').description('Stop the background local task runner.');
  stop.action(() =>
    runCommandAction(runtime, async () => {
      const paths = runnerPaths(runtime.env);
      const pid = await stopRunnerProcess(paths);
      writeSuccess(runtime, { stopped: pid !== null, running: false, ...(pid ? { pid } : {}) });
    }),
  );
  return stop;
}

function createStatusCommand(runtime: CliRuntime): Command {
  const status = new Command('status').description(
    'Show the local runner process, its registrations, and active tasks.',
  );
  status.action(() =>
    runCommandAction(runtime, async () => {
      const paths = runnerPaths(runtime.env);
      const identity = await ensureRunnerDeviceIdentity(paths, runtime.env);
      const record = await readPidRecord(paths);
      const state = await readRunnerState(paths);
      const running = record ? await isRecordedProcess(record.pid, record.startedAt) : false;
      const activeTasks = await readActiveTasks(paths);
      writeSuccess(runtime, {
        running,
        pid: running && record ? record.pid : null,
        deviceId: identity.deviceId,
        deviceName: identity.deviceName,
        entry: state?.entry ?? null,
        cliVersion: state?.cliVersion ?? null,
        startedAt: state?.startedAt ?? null,
        stateDir: paths.dir,
        logPath: paths.log,
        profiles: state?.profiles ?? {},
        activeTasks: activeTasks.map((task) => ({
          runId: task.runId,
          projectId: task.projectId,
          runnerId: task.runnerId,
          agent: task.agent,
          pid: task.pid,
        })),
      });
    }),
  );
  return status;
}

function createLogsCommand(runtime: CliRuntime): Command {
  const logs = new Command('logs')
    .description('Print or follow the local task runner log.')
    .option('-n, --lines <count>', 'number of trailing lines to print', parsePositiveInteger, 50)
    .option('-f, --follow', 'follow appended log lines');
  logs.action((options: RunnerLogsOptions) =>
    runLongRunningAction(runtime, async (signal) => {
      const paths = runnerPaths(runtime.env);
      const lines = options.lines ?? 50;
      runtime.stderr(`Reading ${paths.log}\n`);
      const tail = await readLogTail(paths.log, lines);
      if (tail) runtime.stdout(`${tail}\n`);
      if (!options.follow) return;
      let offset = (await readFile(paths.log, 'utf8').catch(() => '')).length;
      while (!signal.aborted) {
        await delay(LOG_FOLLOW_INTERVAL_MS, signal);
        if (signal.aborted) break;
        const content = await readFile(paths.log, 'utf8').catch(() => '');
        if (content.length < offset) offset = content.length;
        if (content.length > offset) {
          runtime.stdout(content.slice(offset));
          offset = content.length;
        }
      }
    }),
  );
  return logs;
}

/** Runner launch options resolved once so foreground and detached starts agree. */
interface RunnerLaunchOptions {
  profiles: string[];
  agentIds: string[] | undefined;
  deviceName: string | undefined;
  organizationId: string | undefined;
  apiKey: string | undefined;
}

function resolveRunnerLaunch(command: Command, options: RunnerCommandOptions): RunnerLaunchOptions {
  const global = rootCommand(command).opts<GlobalOptions>();
  const names = [...(global.profile ? [global.profile] : []), ...(options.profile ?? [])];
  return {
    profiles: [...new Set(names.filter((name) => name.trim().length > 0))],
    agentIds: agentIdsOption(options),
    deviceName: options.deviceName,
    organizationId: options.org ?? global.org,
    apiKey: global.apiKey,
  };
}

function rootCommand(command: Command): Command {
  let current = command;
  while (current.parent) current = current.parent;
  return current;
}

function agentIdsOption(options: RunnerCommandOptions): string[] | undefined {
  const raw = options.agents?.trim();
  if (!raw) return undefined;
  const ids = raw
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.length > 0 ? ids : undefined;
}

function runRunnerInForeground(
  runtime: CliRuntime,
  launch: RunnerLaunchOptions,
  mirrorLogs: boolean,
): Promise<void> {
  return runLongRunningAction(runtime, async (signal) => {
    await runTaskRunner(
      {
        runtime,
        version: await readCliVersion(),
        ...(mirrorLogs ? { foreground: true } : {}),
        ...(launch.profiles.length > 0 ? { profileNames: launch.profiles } : {}),
        ...(launch.agentIds ? { agentIds: launch.agentIds } : {}),
        ...(launch.deviceName ? { deviceName: launch.deviceName } : {}),
        ...(launch.organizationId ? { organizationIdOverride: launch.organizationId } : {}),
      },
      signal,
    );
  });
}

async function spawnDetachedRunner(
  runtime: CliRuntime,
  paths: RunnerPaths,
  launch: RunnerLaunchOptions,
): Promise<{ pid: number; ready: boolean }> {
  const entry = process.argv[1];
  if (!entry) {
    throw new CliCommandInputError(
      'runner.entry_unavailable',
      'Cannot locate the CLI entry point to start the runner in the background.',
    );
  }
  const args = [entry, 'runner', 'run'];
  for (const profile of launch.profiles) args.push('--profile', profile);
  if (launch.agentIds) args.push('--agents', launch.agentIds.join(','));
  if (launch.deviceName) args.push('--device-name', launch.deviceName);
  if (launch.organizationId) args.push('--org', launch.organizationId);

  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(runtime.env)) {
    if (value !== undefined) childEnv[key] = value;
  }
  if (launch.apiKey) childEnv['PROVON_API_KEY'] = launch.apiKey;
  const logHandle = await open(paths.log, 'a', 0o600);
  try {
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: ['ignore', logHandle.fd, logHandle.fd],
      env: childEnv,
      cwd: process.cwd(),
    });
    child.unref();
    let exited = false;
    child.once('exit', () => {
      exited = true;
    });
    const pid = child.pid ?? 0;
    const deadline = Date.now() + START_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const record = await readPidRecord(paths);
      if (record && record.pid === pid) return { pid, ready: true };
      if (exited || child.exitCode !== null) break;
      await delay(100);
    }
    if (exited || child.exitCode !== null) {
      const reason = await readLastLogMessage(paths.log);
      throw new CliConfigError(
        'runner.start_failed',
        reason
          ? `The local task runner exited before it became ready: ${reason}`
          : `The local task runner exited before it became ready. See ${paths.log}.`,
      );
    }
    return { pid, ready: false };
  } finally {
    await logHandle.close();
  }
}

async function stopRunnerProcess(paths: RunnerPaths): Promise<number | null> {
  const record = await readPidRecord(paths);
  if (!record || !(await isRecordedProcess(record.pid, record.startedAt))) {
    await removeFile(paths.pid);
    return null;
  }
  try {
    process.kill(record.pid, 'SIGTERM');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw new CliCommandInputError(
        'runner.stop_failed',
        `Could not stop runner process ${record.pid}: ${errorMessage(error)}`,
      );
    }
  }
  const deadline = Date.now() + STOP_GRACE_MS;
  while (Date.now() < deadline) {
    if (!(await isRecordedProcess(record.pid, record.startedAt))) break;
    await delay(100);
  }
  if (await isRecordedProcess(record.pid, record.startedAt)) {
    try {
      process.kill(record.pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  await removeFile(paths.pid);
  return record.pid;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}
