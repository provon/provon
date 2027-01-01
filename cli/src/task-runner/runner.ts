import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  TASK_RUNNER_HEARTBEAT_INTERVAL_MS,
  AGENT_TASK_CLAIM_WAIT_MAX_MS,
  primaryTaskSourceFolder,
  type TaskRunnerCapabilities,
  type AgentTaskRunClaim,
} from '@provon/tasks/tasks';
import { createAgentDiscovery } from '../agent-hooks/agent-discovery.js';
import {
  dshBundlePresent,
  dshBundleVersion,
  dshPluginSpecVersion,
  installDshPlugin,
} from '../agent-hooks/dsh-plugin.js';
import { CliApiError, CliConfigError, errorMessage } from '../cli-errors.js';
import type { CliRuntime } from '../cli-runtime.js';
import { resolveApiClientOptions } from '../api-client/auth.js';
import {
  TASK_ID_ENV,
  TASK_RUN_ID_ENV,
  TASK_TRACE_CONFIG_ENV,
} from '@provon/observability/trace/task-telemetry';
import { connectedAgentIds } from './agent-connections.js';
import {
  discoverAgentModels,
  readAgentCliVersion,
  sameRunnerModels,
} from './agent-model-discovery.js';
import {
  buildTaskPrompt,
  DISPATCHABLE_AGENTS,
  dispatchableAgentIds,
  extractTaskQuestion,
  validateAdditionalAgentArguments,
  type DetectedDispatchableAgent,
  type DispatchableAgentAdapter,
  type RunnerAgentModelOption,
} from './agents.js';
import {
  RunnerApi,
  type ClaimedAgentTaskRun,
  type RegisteredRunnerView,
  type RunnerCheck,
  type RunnerCheckResult,
  type RunnerLaunchProfile,
  type RunnerMessagePayload,
  type RunnerModelDiscovery,
} from './api.js';
import { downloadTaskAttachments } from './task-attachments.js';
import {
  captureTaskWorkspaceSnapshot,
  collectTaskChanges,
  type TaskWorkspaceSnapshot,
} from './task-changes.js';
import { GitPushStatus } from './git-push-status.js';
import {
  captureGitBaseCommit,
  resolveTaskSourceFolders,
  taskProcessEnv,
  taskWorkspaceDir,
  type ResolvedTaskSourceFolders,
} from './task-folders.js';
import {
  appendLogLine,
  ensureRunnerDeviceIdentity,
  ensureRunnerDirs,
  isRecordedProcess,
  liveRunnerProcess,
  readActiveTasks,
  readRunnerKeys,
  removeFile,
  runnerPaths,
  writeActiveTasks,
  writePidRecord,
  writeRunnerKeys,
  writeRunnerState,
  type ActiveTaskRecord,
  type TaskRunnerState,
  type RunnerPaths,
} from './state.js';

export interface TaskRunnerOptions {
  runtime: CliRuntime;
  version: string;
  foreground?: boolean;
  profileNames?: string[];
  agentIds?: string[];
  deviceName?: string;
  organizationIdOverride?: string;
}

export interface TaskRunnerSummary {
  deviceId: string;
  deviceName: string;
  profiles: Record<string, { organizationId: string; runners: Record<string, string> }>;
}

interface ProfileInput {
  name: string;
  organizationId: string;
  apiUrl: string;
  credentialType: 'project_api_key' | 'user_access';
  credentialToken: string;
}

interface RunnerSlot {
  profileName: string;
  organizationId: string;
  apiUrl: string;
  api: RunnerApi;
  /** Runner-only credential: claims and reports runs. */
  token: string;
  /** Credential handed to agent processes: guard, telemetry, memory and check reads. */
  agentToken: string;
  /** Public credential row id, shared with the server for lifecycle revocation. */
  agentKeyId: string | null;
  adapter: DispatchableAgentAdapter;
  command: string;
  /** Models and their provenance in the latest runner registration. */
  models: RunnerAgentModelOption[];
  modelDiscovery: RunnerModelDiscovery;
  agentVersion: string | null;
  /** Current server-managed defaults; each execution uses its claim's immutable snapshot instead. */
  launchProfile: RunnerLaunchProfile;
  acceptingTasks: boolean;
  disconnectedAt: number | null;
  runnerId: string;
  maxConcurrentTasks: number;
  wakeSeq: number;
  /** Server-requested delay after the latest heartbeat, capped by active-task liveness needs. */
  nextHeartbeatMs: number;
  abort: AbortController;
  cancelRun: Map<string, () => void>;
  inFlightChecks: Set<string>;
}

interface RunnerTokens {
  runnerToken: string;
  agentToken: string;
  agentKeyId: string | null;
}

/** The runner key only claims, reports and settles tasks. */
const RUNNER_KEY_CAPABILITIES = ['tasks:run'] as const;

/**
 * The agent process gets a separate key for its Provon integration so a task
 * cannot claim or settle other tasks or read project data outside those
 * integration endpoints.
 */
const AGENT_KEY_CAPABILITIES = [
  'guard:invoke',
  'telemetry:ingest',
  'memory:read',
  'guides:read',
] as const;

const MESSAGE_FLUSH_INTERVAL_MS = 500;
const MESSAGE_FLUSH_BATCH = 20;
const CANCEL_GRACE_MS = 5_000;
const CLAIM_RETRY_DELAY_MS = 2_000;
/** Minimum spacing between empty claims, in case a server or proxy answers without long-polling. */
const CLAIM_MIN_IDLE_MS = 500;
/** Heartbeat cadence while a task is executing so cancel requests arrive within seconds. */
const ACTIVE_TASK_HEARTBEAT_INTERVAL_MS = 2_000;
const HEARTBEAT_TICK_MS = 1_000;
const MAX_STDERR_CHARS = 4_000;
const MAX_MESSAGE_TEXT_CHARS = 8_000;

/**
 * Runs the local task runner until `signal` aborts.
 *
 * For every credential profile it resolves the organization credential
 * (creating a `Runner (<device>)` organization key for user-access profiles),
 * registers one runner per dispatchable agent connected to that organization,
 * then claims and executes tasks across the organization's projects while
 * heartbeating their liveness.
 */
export async function runTaskRunner(
  options: TaskRunnerOptions,
  signal: AbortSignal,
): Promise<TaskRunnerSummary> {
  const env = options.runtime.env;
  const paths = runnerPaths(env);
  await ensureRunnerDirs(paths);
  // One live runner per state directory: a second process would share the
  // runner registration and overwrite the active-task records.
  const live = await liveRunnerProcess(paths);
  if (live && live.record.pid !== process.pid) {
    throw new CliConfigError(
      'runner.already_running',
      `A task runner is already running for this state directory (pid ${live.record.pid}). Stop it with "provon runner stop" first.`,
    );
  }
  const log = (message: string) => {
    void appendLogLine(paths.log, message);
    if (options.foreground) options.runtime.stderr(`${message}\n`);
  };
  const logInfo = (message: string) => {
    log(message);
  };

  const { deviceId, deviceName } = await ensureRunnerDeviceIdentity(paths, env, options.deviceName);

  const profileInputs = await resolveProfiles(options, logInfo);
  if (profileInputs.length === 0) {
    const message =
      'No authenticated organization profile is available. Run "provon auth login" or "provon auth token set --org <id> --api-key <key>".';
    logInfo(message);
    throw new CliConfigError('runner.no_profiles', message);
  }

  const adapters = detectDispatchableAgents(options.agentIds, logInfo);
  if (adapters.length === 0) {
    const message = `No dispatchable agent CLI was found on this machine (supported: ${dispatchableAgentIds().join(', ')}).`;
    logInfo(message);
    throw new CliConfigError('runner.no_agents', message);
  }

  const keyStore = await readRunnerKeys(paths);
  const slots: RunnerSlot[] = [];
  const profileState: Record<string, { organizationId: string; runners: Record<string, string> }> =
    {};
  let state: TaskRunnerState = {
    version: 1,
    deviceId,
    deviceName,
    pid: process.pid,
    entry: process.argv[1] ?? '',
    cliVersion: options.version,
    startedAt: Date.now(),
    profiles: {},
  };

  let persistStateChain: Promise<void> = Promise.resolve();
  const persistState = () => {
    for (const slot of slots) {
      const entry = (profileState[slot.profileName] ??= {
        organizationId: slot.organizationId,
        runners: {},
      });
      entry.runners[slot.adapter.id] = slot.runnerId;
    }
    state = { ...state, profiles: profileState };
    const snapshot = {
      ...state,
      profiles: Object.fromEntries(
        Object.entries(profileState).map(([name, profile]) => [
          name,
          { organizationId: profile.organizationId, runners: { ...profile.runners } },
        ]),
      ),
    };
    persistStateChain = persistStateChain
      .then(() => writeRunnerState(paths, snapshot))
      .catch((error: unknown) => {
        logInfo(`could not persist runner state: ${errorMessage(error)}`);
      });
    return persistStateChain;
  };

  let connectedAgentAvailable = false;
  for (const profile of profileInputs) {
    const connected = connectedAgentIds(profile.organizationId);
    const profileAdapters = adapters.filter(({ adapter }) => connected.has(adapter.id));
    for (const { adapter } of adapters) {
      if (!connected.has(adapter.id)) {
        logInfo(
          `agent ${adapter.id}: not connected to organization ${profile.organizationId}; skipped`,
        );
      }
    }
    if (profileAdapters.length === 0) {
      logInfo(
        `profile ${profile.name}: no connected agent for organization ${profile.organizationId}`,
      );
      continue;
    }
    connectedAgentAvailable = true;
    const api = new RunnerApi({ apiUrl: profile.apiUrl, fetchImpl: options.runtime.fetchImpl });
    let tokens: RunnerTokens;
    try {
      tokens = await resolveRunnerToken(profile, api, deviceName, keyStore, paths);
    } catch (error) {
      logInfo(`profile ${profile.name}: credential setup failed: ${errorMessage(error)}`);
      continue;
    }
    profileState[profile.name] = { organizationId: profile.organizationId, runners: {} };
    for (const { adapter, command } of profileAdapters) {
      try {
        const registered = await registerRunner(
          api,
          tokens.runnerToken,
          deviceId,
          deviceName,
          adapter,
          adapter.fallbackModels,
          null,
          initialModelDiscovery(adapter),
          tokens.agentKeyId,
        );
        const slot: RunnerSlot = {
          profileName: profile.name,
          organizationId: profile.organizationId,
          apiUrl: profile.apiUrl,
          api,
          token: tokens.runnerToken,
          agentToken: tokens.agentToken,
          agentKeyId: tokens.agentKeyId,
          adapter,
          command,
          models: registered.runner.capabilities.models,
          modelDiscovery: registered.runner.capabilities.model_discovery,
          agentVersion: registered.runner.agent_version,
          launchProfile: registered.runner.launch_profile,
          acceptingTasks: registered.runner.accepting_tasks,
          disconnectedAt: registered.runner.disconnected_at,
          runnerId: registered.runner.id,
          maxConcurrentTasks: registered.runner.max_concurrent_tasks,
          wakeSeq: registered.runner.wake_seq,
          nextHeartbeatMs: TASK_RUNNER_HEARTBEAT_INTERVAL_MS,
          abort: new AbortController(),
          cancelRun: new Map(),
          inFlightChecks: new Set(),
        };
        slots.push(slot);
        profileState[profile.name]!.runners[adapter.id] = slot.runnerId;
        logInfo(
          `registered runner ${slot.runnerId} for ${adapter.id} on ${deviceName} (profile ${profile.name})`,
        );
      } catch (error) {
        if (
          profile.credentialType === 'user_access' &&
          error instanceof CliApiError &&
          (error.status === 401 || error.status === 403)
        ) {
          // A stored runner key may have been revoked; mint a fresh pair once.
          delete keyStore.keys[profile.name];
          await writeRunnerKeys(paths, keyStore);
          try {
            tokens = await resolveRunnerToken(profile, api, deviceName, keyStore, paths);
            const registered = await registerRunner(
              api,
              tokens.runnerToken,
              deviceId,
              deviceName,
              adapter,
              adapter.fallbackModels,
              null,
              initialModelDiscovery(adapter),
              tokens.agentKeyId,
            );
            const slot: RunnerSlot = {
              profileName: profile.name,
              organizationId: profile.organizationId,
              apiUrl: profile.apiUrl,
              api,
              token: tokens.runnerToken,
              agentToken: tokens.agentToken,
              agentKeyId: tokens.agentKeyId,
              adapter,
              command,
              models: registered.runner.capabilities.models,
              modelDiscovery: registered.runner.capabilities.model_discovery,
              agentVersion: registered.runner.agent_version,
              launchProfile: registered.runner.launch_profile,
              acceptingTasks: registered.runner.accepting_tasks,
              disconnectedAt: registered.runner.disconnected_at,
              runnerId: registered.runner.id,
              maxConcurrentTasks: registered.runner.max_concurrent_tasks,
              wakeSeq: registered.runner.wake_seq,
              nextHeartbeatMs: TASK_RUNNER_HEARTBEAT_INTERVAL_MS,
              abort: new AbortController(),
              cancelRun: new Map(),
              inFlightChecks: new Set(),
            };
            slots.push(slot);
            profileState[profile.name]!.runners[adapter.id] = slot.runnerId;
            logInfo(
              `registered runner ${slot.runnerId} for ${adapter.id} on ${deviceName} (profile ${profile.name})`,
            );
            continue;
          } catch (retryError) {
            logInfo(
              `profile ${profile.name}: register ${adapter.id} failed after key rotation: ${errorMessage(retryError)}`,
            );
            continue;
          }
        }
        logInfo(
          `profile ${profile.name}: register ${adapter.id} failed: ${describeRegisterError(error)}`,
        );
      }
    }
  }

  if (slots.length === 0) {
    const message = connectedAgentAvailable
      ? 'No task runner could be registered. Check that the organization key carries the tasks:run capability.'
      : 'No connected agent was found for the configured organization. Connect an agent in Settings → Agents or run "provon hook install --org <id>" / "provon plugin install dsh --org <id>", then start the runner again.';
    logInfo(message);
    throw new CliConfigError(
      connectedAgentAvailable ? 'runner.registration_failed' : 'runner.no_connected_agents',
      message,
    );
  }

  await persistState();
  await writePidRecord(paths, {
    pid: process.pid,
    entry: state.entry,
    cliVersion: options.version,
    startedAt: state.startedAt,
  });
  ensureDshPluginInstalled(slots, logInfo);

  const activeTasks: ActiveTaskRecord[] = [];
  let persistActiveChain: Promise<void> = Promise.resolve();
  const persistActiveTasks = () => {
    const snapshot = activeTasks.map((record) => ({ ...record }));
    persistActiveChain = persistActiveChain
      .then(() => writeActiveTasks(paths, snapshot))
      .catch((error: unknown) => {
        logInfo(`could not persist active tasks: ${errorMessage(error)}`);
      });
    return persistActiveChain;
  };
  await recoverLeftoverTasks(slots, paths, logInfo);

  let shuttingDown = false;
  const workers = slots.map((slot) =>
    runSlotWorker({
      slot,
      paths,
      env,
      signal,
      activeTasks,
      persistActiveTasks,
      isShuttingDown: () => shuttingDown,
      log: logInfo,
    }),
  );

  const heartbeatLoop = runHeartbeatLoop(
    slots,
    paths,
    keyStore,
    deviceId,
    deviceName,
    env,
    logInfo,
    signal,
    persistState,
    () => activeTasks.length > 0,
  );
  const modelRefresh = Promise.allSettled(
    slots.map((slot) => refreshSlotModels(slot, env, deviceId, deviceName, logInfo, signal)),
  );

  await waitForAbort(signal);
  shuttingDown = true;
  for (const slot of slots) slot.abort.abort();
  await Promise.race([
    Promise.allSettled([...workers, heartbeatLoop, modelRefresh]),
    delay(15_000),
  ]);
  for (const slot of slots) {
    await slot.api.deregister(slot.token, slot.runnerId).catch(() => undefined);
  }
  await writeActiveTasks(paths, []);
  await removeFile(paths.pid);
  await writeRunnerState(paths, { ...state, pid: 0 });
  logInfo('runner stopped');
  return { deviceId, deviceName, profiles: profileState };
}

async function resolveProfiles(
  options: TaskRunnerOptions,
  log: (message: string) => void,
): Promise<ProfileInput[]> {
  const env = options.runtime.env;
  const config = await options.runtime.authStore.read(env);
  const activeProfile = config?.activeProfile ?? 'default';
  const requested = options.profileNames?.filter(Boolean) ?? [];
  const names =
    requested.length > 0
      ? requested
      : config && Object.keys(config.profiles).length > 0
        ? Object.keys(config.profiles)
        : [activeProfile];
  const profiles: ProfileInput[] = [];
  for (const name of names) {
    try {
      const resolved = await resolveApiClientOptions({
        profile: name,
        ...(options.organizationIdOverride
          ? { organizationId: options.organizationIdOverride }
          : {}),
        env,
        fetchImpl: options.runtime.fetchImpl,
        authStore: options.runtime.authStore,
      });
      if (!resolved.organizationId) {
        log(`profile ${name}: no organization id configured; skipped`);
        continue;
      }
      profiles.push({
        name,
        organizationId: resolved.organizationId,
        apiUrl: resolved.apiUrl,
        credentialType: resolved.credentialType,
        credentialToken: resolved.accessToken,
      });
    } catch (error) {
      log(`profile ${name}: ${errorMessage(error)}`);
    }
  }
  return profiles;
}

/**
 * Agents the runner would register right now for the given launch options,
 * keyed by profile name. Returns null when no profile resolves, so callers do
 * not mistake an unreadable config for "no connected agents".
 */
export async function runnerAgentSelection(input: {
  runtime: CliRuntime;
  profileNames?: string[];
  agentIds?: string[];
  organizationIdOverride?: string;
}): Promise<Record<string, string[]> | null> {
  const options: TaskRunnerOptions = {
    runtime: input.runtime,
    version: '',
    ...(input.profileNames ? { profileNames: input.profileNames } : {}),
    ...(input.agentIds ? { agentIds: input.agentIds } : {}),
    ...(input.organizationIdOverride
      ? { organizationIdOverride: input.organizationIdOverride }
      : {}),
  };
  const profiles = await resolveProfiles(options, () => undefined);
  if (profiles.length === 0) return null;
  const adapters = detectDispatchableAgents(input.agentIds, () => undefined);
  const selection: Record<string, string[]> = {};
  for (const profile of profiles) {
    const connected = connectedAgentIds(profile.organizationId);
    const agents = adapters
      .map(({ adapter }) => adapter.id)
      .filter((id) => connected.has(id))
      .sort();
    if (agents.length > 0) selection[profile.name] = agents;
  }
  return selection;
}

/**
 * Whether a running runner's registered agents still match what is connected
 * now. Unknown selections never trigger a restart.
 */
export function runnerStateMatchesSelection(
  state: TaskRunnerState | null,
  desired: Record<string, string[]> | null,
): boolean {
  if (!desired || !state) return true;
  const normalize = (value: Record<string, string[]>) =>
    Object.fromEntries(
      Object.entries(value)
        .filter(([, agents]) => agents.length > 0)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, agents]) => [name, [...agents].sort()]),
    );
  const registered: Record<string, string[]> = {};
  for (const [name, profile] of Object.entries(state.profiles)) {
    registered[name] = Object.keys(profile.runners);
  }
  return JSON.stringify(normalize(registered)) === JSON.stringify(normalize(desired));
}

function detectDispatchableAgents(
  agentIds: string[] | undefined,
  log: (message: string) => void,
): DetectedDispatchableAgent[] {
  const discovery = createAgentDiscovery();
  const wanted = agentIds?.filter(Boolean) ?? [];
  const adapters = DISPATCHABLE_AGENTS.filter(
    (adapter) => wanted.length === 0 || wanted.includes(adapter.id),
  );
  const detected: DetectedDispatchableAgent[] = [];
  for (const adapter of adapters) {
    const result = discovery.resolve(adapter.target);
    if (result.cli) {
      detected.push({ adapter, command: result.cli });
    } else {
      log(`agent ${adapter.id}: CLI not found on this machine; skipped`);
    }
  }
  return detected;
}

async function resolveRunnerToken(
  profile: ProfileInput,
  api: RunnerApi,
  deviceName: string,
  keyStore: Awaited<ReturnType<typeof readRunnerKeys>>,
  paths: RunnerPaths,
): Promise<RunnerTokens> {
  if (profile.credentialType === 'project_api_key') {
    // A caller-supplied key cannot be split by the runner.
    return {
      runnerToken: profile.credentialToken,
      agentToken: profile.credentialToken,
      agentKeyId: null,
    };
  }
  const existing = keyStore.keys[profile.name];
  if (
    existing &&
    existing.organizationId === profile.organizationId &&
    existing.apiUrl === profile.apiUrl &&
    RUNNER_KEY_CAPABILITIES.every((capability) => existing.capabilities?.includes(capability)) &&
    existing.agentKeyId &&
    existing.agentApiKey &&
    AGENT_KEY_CAPABILITIES.every((capability) => existing.agentCapabilities?.includes(capability))
  ) {
    return {
      runnerToken: existing.apiKey,
      agentToken: existing.agentApiKey,
      agentKeyId: existing.agentKeyId,
    };
  }
  const runnerName = `Runner (${deviceName})`;
  const created = await api.createOrganizationApiKey(
    profile.credentialToken,
    profile.organizationId,
    {
      name: runnerName,
      capabilities: [...RUNNER_KEY_CAPABILITIES],
      scope: 'org',
    },
  );
  let agentKey: Awaited<ReturnType<RunnerApi['createOrganizationApiKey']>>;
  try {
    agentKey = await api.createOrganizationApiKey(profile.credentialToken, profile.organizationId, {
      name: `Task agent (${deviceName})`,
      capabilities: [...AGENT_KEY_CAPABILITIES],
      scope: 'org',
    });
  } catch (error) {
    await api
      .revokeOrganizationApiKey(profile.credentialToken, profile.organizationId, created.id)
      .catch(() => undefined);
    throw error;
  }
  if (existing && existing.organizationId === profile.organizationId) {
    await api
      .revokeOrganizationApiKey(profile.credentialToken, profile.organizationId, existing.keyId)
      .catch(() => undefined);
    if (existing.agentKeyId) {
      await api
        .revokeOrganizationApiKey(
          profile.credentialToken,
          profile.organizationId,
          existing.agentKeyId,
        )
        .catch(() => undefined);
    }
  }
  keyStore.keys[profile.name] = {
    keyId: created.id,
    apiKey: created.secretKey,
    name: runnerName,
    organizationId: profile.organizationId,
    apiUrl: profile.apiUrl,
    capabilities: [...RUNNER_KEY_CAPABILITIES],
    agentKeyId: agentKey.id,
    agentApiKey: agentKey.secretKey,
    agentCapabilities: [...AGENT_KEY_CAPABILITIES],
  };
  await writeRunnerKeys(paths, keyStore);
  return {
    runnerToken: created.secretKey,
    agentToken: agentKey.secretKey,
    agentKeyId: agentKey.id,
  };
}

/**
 * Dispatched DeepSeek Harness tasks run through the headless profile; make
 * sure it carries the current Provon plugin so guard decisions and traces
 * cover that work. Per-task connection settings are supplied by the runner
 * patch file. An older installed plugin is upgraded because dsh rejects or
 * fails to load engines-incompatible versions.
 */
function ensureDshPluginInstalled(slots: RunnerSlot[], log: (message: string) => void): void {
  const slot = slots.find((candidate) => candidate.adapter.provonPluginConfig);
  if (!slot) return;
  const expectedVersion = dshPluginSpecVersion();
  if (
    dshBundlePresent('headless') &&
    (!expectedVersion || dshBundleVersion('headless') === expectedVersion)
  ) {
    return;
  }
  try {
    installDshPlugin({
      profile: 'headless',
      apiKey: slot.agentToken,
      apiOrigin: slot.apiUrl,
      organizationId: slot.organizationId,
    });
    log('installed the Provon plugin into the dsh headless profile for dispatched tasks');
  } catch (error) {
    log(
      `could not install the Provon plugin into the dsh headless profile: ${errorMessage(error)}`,
    );
  }
}

/** Writes the adapter's plugin config overlay for one task and returns its path. */
async function writeProvonPluginPatch(
  slot: RunnerSlot,
  run: Pick<AgentTaskRunClaim, 'id'>,
  paths: RunnerPaths,
): Promise<string | undefined> {
  const content = slot.adapter.provonPluginConfig?.({
    apiUrl: slot.apiUrl,
    apiKey: slot.agentToken,
  });
  if (!content) return undefined;
  const profile = slot.profileName.replace(/[^A-Za-z0-9._-]/g, '_');
  const file = join(paths.dir, `provon-plugin-${profile}-${slot.adapter.id}-${run.id}.yml`);
  await writeFile(file, content, { mode: 0o600 });
  return file;
}

function registerRunner(
  api: RunnerApi,
  token: string,
  deviceId: string,
  deviceName: string,
  adapter: DispatchableAgentAdapter,
  models: readonly RunnerAgentModelOption[],
  agentVersion: string | null,
  modelDiscovery: RunnerModelDiscovery,
  agentKeyId: string | null,
) {
  const capabilities: TaskRunnerCapabilities = {
    models: [...models],
    model_discovery: modelDiscovery,
    session_resume: adapter.launch.resume,
  };
  return api.registerRunner(token, {
    device_id: deviceId,
    device_name: deviceName,
    agent: adapter.id,
    agent_version: agentVersion,
    capabilities,
    agent_credential_key_id: agentKeyId,
  });
}

function initialModelDiscovery(adapter: DispatchableAgentAdapter): RunnerModelDiscovery {
  return {
    source: 'fallback',
    reason:
      adapter.launch.modelDiscovery === 'none'
        ? 'this agent does not list its models'
        : 'model discovery has not completed yet',
  };
}

function describeRegisterError(error: unknown): string {
  if (error instanceof CliApiError && (error.status === 401 || error.status === 403)) {
    return `${errorMessage(error)} — the organization API key needs the tasks:run capability; create one with "provon api-keys create --scope org --name 'Runner (${'<hostname>'})' --capabilities tasks:run" and pass it via "provon auth token set --org <id>".`;
  }
  return errorMessage(error);
}

async function recoverLeftoverTasks(
  slots: RunnerSlot[],
  paths: RunnerPaths,
  log: (message: string) => void,
): Promise<void> {
  const leftovers = await readActiveTasks(paths);
  if (leftovers.length === 0) return;
  for (const record of leftovers) {
    if (record.pid) {
      // A recorded pid is only a number; signal it only while it still is the
      // agent process this runner spawned.
      if (await isRecordedProcess(record.pid, record.pidStartedAt)) {
        killProcessGroup(record.pid, 'SIGTERM');
      } else {
        log(
          `leftover process ${record.pid} is gone or no longer the recorded agent; not signalling it`,
        );
      }
    }
    const slot = slots.find((candidate) => candidate.runnerId === record.runnerId);
    if (!slot) continue;
    await slot.api
      .failRun(
        slot.token,
        record.projectId,
        slot.runnerId,
        record.runId,
        record.attempt || 1,
        'runner_restarted',
        'The task runner restarted before the task finished.',
      )
      .catch((error: unknown) => {
        log(`could not settle leftover run ${record.runId}: ${errorMessage(error)}`);
      });
  }
  await writeActiveTasks(paths, []);
}

interface SlotWorkerContext {
  slot: RunnerSlot;
  paths: RunnerPaths;
  env: Record<string, string | undefined>;
  signal: AbortSignal;
  activeTasks: ActiveTaskRecord[];
  persistActiveTasks: () => Promise<void>;
  isShuttingDown: () => boolean;
  log: (message: string) => void;
}

async function runSlotWorker(context: SlotWorkerContext): Promise<void> {
  const { slot, signal, log } = context;
  const running = new Set<Promise<void>>();
  try {
    while (!signal.aborted) {
      if (!slot.acceptingTasks || slot.disconnectedAt !== null) {
        await delay(HEARTBEAT_TICK_MS, signal);
        continue;
      }
      if (running.size >= slot.maxConcurrentTasks) {
        await Promise.race(running);
        continue;
      }
      if (slot.abort.signal.aborted) slot.abort = new AbortController();
      const claimSignal = AbortSignal.any([signal, slot.abort.signal]);
      const claimStartedAt = Date.now();
      const runnerId = slot.runnerId;
      let claim;
      try {
        claim = await slot.api.claimRuns(
          slot.token,
          runnerId,
          {
            max_runs: 1,
            wait_ms: AGENT_TASK_CLAIM_WAIT_MAX_MS,
            since_wake_seq: slot.wakeSeq,
            held_run_ids: context.activeTasks
              .filter((record) => record.runnerId === runnerId)
              .map((record) => record.runId),
          },
          claimSignal,
        );
      } catch (error) {
        if (signal.aborted) return;
        log(`claim failed for ${slot.adapter.id}: ${errorMessage(error)}`);
        await delay(CLAIM_RETRY_DELAY_MS, signal);
        continue;
      }
      if (slot.runnerId === runnerId) slot.wakeSeq = claim.wake_seq;
      const run = claim.runs[0];
      if (!run) {
        if (Date.now() - claimStartedAt < CLAIM_MIN_IDLE_MS) {
          await delay(CLAIM_MIN_IDLE_MS, signal);
        }
        continue;
      }
      log(`run ${run.id} received by runner ${runnerId} (${slot.adapter.id})`);
      const work = executeTask(context, run, runnerId)
        .catch(async (error: unknown) => {
          const message = errorMessage(error);
          log(`run ${run.id}: execution failed: ${message}`);
          await slot.api
            .failRun(
              slot.token,
              run.project_id,
              runnerId,
              run.id,
              run.attempts,
              'runner_error',
              message,
            )
            .catch((cause: unknown) =>
              log(`run ${run.id}: fail report failed: ${errorMessage(cause)}`),
            );
        })
        .finally(async () => {
          slot.cancelRun.delete(run.id);
          const index = context.activeTasks.findIndex((record) => record.runId === run.id);
          if (index >= 0) context.activeTasks.splice(index, 1);
          await context.persistActiveTasks();
        });
      running.add(work);
      void work.then(() => running.delete(work));
    }
  } finally {
    await Promise.allSettled(running);
  }
}

async function executeTask(
  context: SlotWorkerContext,
  run: ClaimedAgentTaskRun,
  runnerId: string,
): Promise<void> {
  const { slot, paths, env, activeTasks, persistActiveTasks, isShuttingDown, log, signal } =
    context;
  validateAdditionalAgentArguments(slot.adapter, run.launch_profile.arguments);
  const command = run.launch_profile.command ?? slot.command;
  // Follow-up runs of the same task work in the same bound project folders and,
  // when the adapter supports it, continue the previous agent session. The
  // organization runner works in the project carried by the claimed run.
  const projectId = run.project_id;
  const baseFile = join(paths.tasks, `${run.task_id}.base`);
  const activeRecord: ActiveTaskRecord = {
    runId: run.id,
    projectId,
    attempt: run.attempts,
    runnerId,
    agent: slot.adapter.id,
    workspaceDir: primaryTaskSourceFolder(run.source_folders)?.path ?? '',
    pid: null,
    startedAt: Date.now(),
  };
  activeTasks.push(activeRecord);
  await persistActiveTasks();

  const preparationCancel = new AbortController();
  const preparationSignal = AbortSignal.any([signal, preparationCancel.signal]);
  slot.cancelRun.set(run.id, () => preparationCancel.abort());
  try {
    await slot.api.startRun(slot.token, projectId, runnerId, run.id, run.attempts);
  } catch (error) {
    log(`run ${run.id}: start rejected: ${errorMessage(error)}`);
    return;
  }

  let provonPluginPatchPath: string | undefined;
  let baseline: TaskWorkspaceSnapshot | null = null;
  let resolvedFolders: ResolvedTaskSourceFolders;
  let baseCommit: string | null = null;
  let preparationFailure = 'source_folder_unavailable';
  try {
    resolvedFolders = await resolveTaskSourceFolders({
      folders: run.source_folders,
      env,
      fallbackDir: taskWorkspaceDir(paths.tasks, run.task_id),
    });
    activeRecord.workspaceDir = resolvedFolders.primaryDir;
    const recordedBase = await readFile(baseFile, 'utf8')
      .then((value) => value.trim())
      .catch(() => '');
    if (recordedBase) {
      baseCommit = recordedBase;
    } else {
      baseCommit = await captureGitBaseCommit({ directory: resolvedFolders.primaryDir, env });
      if (baseCommit) {
        await writeFile(baseFile, baseCommit, { mode: 0o600 }).catch(() => undefined);
      }
    }
    preparationFailure = 'plugin_config_failed';
    provonPluginPatchPath = await writeProvonPluginPatch(slot, run, paths);
    preparationSignal.throwIfAborted();
  } catch (error) {
    const outcome = preparationCancel.signal.aborted
      ? slot.api.cancelRunAck(slot.token, projectId, runnerId, run.id, run.attempts)
      : slot.api.failRun(
          slot.token,
          projectId,
          runnerId,
          run.id,
          run.attempts,
          signal.aborted ? 'runner_shutdown' : preparationFailure,
          signal.aborted ? 'The task runner stopped before the task started.' : errorMessage(error),
        );
    await outcome.catch((cause: unknown) => {
      log(`run ${run.id}: preparation report failed: ${errorMessage(cause)}`);
    });
    return;
  }
  const workspaceDir = resolvedFolders.primaryDir;
  baseline = await captureTaskWorkspaceSnapshot({ directory: workspaceDir, env });
  const localAttachments = await downloadTaskAttachments({
    api: slot.api,
    token: slot.token,
    projectId: projectId,
    runnerId,
    runId: run.id,
    taskId: run.task_id,
    attachments: run.attachments,
    directory: paths.tasks,
    log,
  });
  const prompt = buildTaskPrompt({
    prompt: run.prompt,
    contextRefs: run.context_refs,
    sourceFolders: resolvedFolders.folders,
    workingDir: workspaceDir,
    attachments: localAttachments.map(({ attachment, path }) => ({
      path,
      filename: attachment.filename,
    })),
  });
  const pendingMessages: RunnerMessagePayload[] = [];
  let nextSeq = 1;
  let lastAgentSessionId: string | undefined;
  let reportedAgentSessionId: string | undefined;
  let lastFinalText: string | undefined;
  let streamError: string | undefined;
  let stderrTail = '';
  let cancelled = false;
  let stdoutBuffer = '';
  let messagesStopped = false;
  let stopLocalRun: () => void = () => undefined;
  let flushChain: Promise<void> = Promise.resolve();
  const gitPush = new GitPushStatus();

  const flushBatch = async (): Promise<void> => {
    if (messagesStopped || pendingMessages.length === 0) return;
    const batch = pendingMessages.splice(0, MESSAGE_FLUSH_BATCH);
    let retry = false;
    await slot.api
      .reportMessages(slot.token, projectId, runnerId, run.id, run.attempts, batch)
      .catch((error: unknown) => {
        if (error instanceof CliApiError && error.status === 409) {
          // The server settled this run (canceled or lost); stop the local
          // agent instead of streaming into a run nobody accepts.
          messagesStopped = true;
          pendingMessages.length = 0;
          log(`run ${run.id}: server no longer accepts messages; stopping the agent`);
          stopLocalRun();
          return;
        }
        pendingMessages.unshift(...batch);
        retry = true;
        log(`run ${run.id}: message report failed: ${errorMessage(error)}`);
      });
    if (!retry) return;
    // Leave the batch queued; the next flush (or the final drain) retries it.
  };

  const flushMessages = (): Promise<void> => {
    flushChain = flushChain.then(flushBatch);
    return flushChain;
  };

  const drainMessages = async (): Promise<void> => {
    let failedRounds = 0;
    while (pendingMessages.length > 0 && !messagesStopped && failedRounds < 3) {
      const before = pendingMessages.length;
      await flushMessages();
      if (pendingMessages.length >= before) failedRounds += 1;
    }
  };

  const recordEvent = (kind: RunnerMessagePayload['kind'], payload: Record<string, unknown>) => {
    if (messagesStopped) return;
    gitPush.observe(kind, payload);
    pendingMessages.push({ seq: nextSeq, kind, payload: truncatePayload(payload) });
    nextSeq += 1;
    if (pendingMessages.length >= MESSAGE_FLUSH_BATCH) void flushMessages();
  };

  // Report the agent session as soon as the CLI stream names it so the task's
  // Trajectory and Tree tabs can open its synced traces while the run is active.
  const recordAgentSessionId = (agentSessionId: string | undefined) => {
    if (!agentSessionId || agentSessionId === reportedAgentSessionId) return;
    reportedAgentSessionId = agentSessionId;
    lastAgentSessionId = agentSessionId;
    recordEvent('session', { cwd: workspaceDir, agent_session_id: agentSessionId });
  };

  recordEvent('session', { cwd: workspaceDir });
  const invocation = slot.adapter.buildInvocation({
    command,
    additionalArguments: run.launch_profile.arguments,
    prompt,
    model: run.model,
    reasoningEffort: run.reasoning_effort,
    workspaceDir,
    ...(run.resume_agent_session_id ? { resumeAgentSessionId: run.resume_agent_session_id } : {}),
    ...(provonPluginPatchPath ? { provonPluginPatchPath } : {}),
  });

  let child: ChildProcess;
  try {
    const baseEnv = { ...taskProcessEnv(env), ...taskTelemetryEnvironment(slot, run) };
    const childEnv = slot.adapter.launchEnvironment?.(baseEnv) ?? baseEnv;
    child = spawn(invocation.command, invocation.args, {
      cwd: workspaceDir,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
  } catch (error) {
    await baseline?.cleanup();
    baseline = null;
    await slot.api
      .failRun(
        slot.token,
        projectId,
        runnerId,
        run.id,
        run.attempts,
        'spawn_failed',
        `Could not start ${slot.adapter.label}: ${errorMessage(error)}`,
      )
      .catch(() => undefined);
    return;
  }
  activeRecord.pid = child.pid ?? null;
  activeRecord.pidStartedAt = child.pid ? Date.now() : undefined;

  const flushTimer = setInterval(() => {
    void flushMessages();
  }, MESSAGE_FLUSH_INTERVAL_MS);

  const killChild = (signalName: NodeJS.Signals) => {
    if (!child.pid) return;
    if (process.platform === 'win32') {
      child.kill(signalName);
    } else {
      killProcessGroup(child.pid, signalName);
    }
  };

  const cancelHandler = () => {
    if (cancelled) return;
    cancelled = true;
    killChild('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) killChild('SIGKILL');
    }, CANCEL_GRACE_MS).unref();
  };
  stopLocalRun = cancelHandler;
  slot.cancelRun.set(run.id, cancelHandler);
  const onShutdown = () => {
    if (child.exitCode === null && child.signalCode === null) killChild('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) killChild('SIGKILL');
    }, CANCEL_GRACE_MS).unref();
  };
  signal.addEventListener('abort', onShutdown, { once: true });
  if (preparationCancel.signal.aborted) cancelHandler();
  else if (signal.aborted) onShutdown();

  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = stdoutBuffer.slice(0, newline);
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      newline = stdoutBuffer.indexOf('\n');
      if (!line.trim()) continue;
      const parsed = slot.adapter.parseLine(line);
      if (!parsed) continue;
      recordAgentSessionId(parsed.agentSessionId);
      if (parsed.finalText !== undefined) lastFinalText = parsed.finalText;
      if (parsed.error) streamError = parsed.error;
      for (const event of parsed.events) recordEvent(event.kind, event.payload);
    }
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-MAX_STDERR_CHARS);
  });

  const startedAt = Date.now();
  const exitPromise = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
    error?: Error;
  }>((resolve) => {
    child.once('error', (error) => resolve({ code: null, signal: null, error }));
    child.once('close', (code, closeSignal) => resolve({ code, signal: closeSignal }));
  });
  await persistActiveTasks();
  const exit = await exitPromise;
  signal.removeEventListener('abort', onShutdown);
  clearInterval(flushTimer);
  if (stdoutBuffer.trim()) {
    const parsed = slot.adapter.parseLine(stdoutBuffer);
    if (parsed) {
      recordAgentSessionId(parsed.agentSessionId);
      if (parsed.finalText !== undefined) lastFinalText = parsed.finalText;
      if (parsed.error) streamError = parsed.error;
      for (const event of parsed.events) recordEvent(event.kind, event.payload);
    }
  }
  await drainMessages();
  slot.cancelRun.delete(run.id);

  const durationMs = Date.now() - startedAt;
  const checkpointFor = async () => {
    const head = baseCommit ? await captureGitBaseCommit({ directory: workspaceDir, env }) : null;
    const changes =
      baseline || baseCommit
        ? await collectTaskChanges({
            directory: workspaceDir,
            ...(baseline ? { baseline } : {}),
            ...(baseCommit ? { baseCommit } : {}),
            env,
          }).catch((error: unknown) => {
            log(`run ${run.id}: could not collect folder changes: ${errorMessage(error)}`);
            return undefined;
          })
        : undefined;
    return {
      exit_code: exit.code,
      duration_ms: durationMs,
      ...(baseCommit ? { base_commit: baseCommit } : {}),
      ...(head ? { head_commit: head } : {}),
      ...(lastAgentSessionId ? { agent_session_id: lastAgentSessionId } : {}),
      ...(changes ? { changes } : {}),
    };
  };
  const finalText = lastFinalText?.slice(0, MAX_MESSAGE_TEXT_CHARS);
  const question = extractTaskQuestion(lastFinalText);
  try {
    if (cancelled) {
      await slot.api
        .cancelRunAck(slot.token, projectId, runnerId, run.id, run.attempts, await checkpointFor())
        .catch((error: unknown) => {
          log(`run ${run.id}: cancel ack failed: ${errorMessage(error)}`);
        });
    } else if (isShuttingDown() || signal.aborted) {
      await slot.api
        .failRun(
          slot.token,
          projectId,
          runnerId,
          run.id,
          run.attempts,
          'runner_shutdown',
          'The task runner stopped before the task finished.',
          await checkpointFor(),
        )
        .catch(() => undefined);
    } else if (question) {
      const reported = await slot.api
        .askQuestion(slot.token, projectId, runnerId, run.id, run.attempts, question, {
          ...(await checkpointFor()),
          ...(finalText ? { text: finalText } : {}),
        })
        .catch((error: unknown) => {
          log(`run ${run.id}: question report failed: ${errorMessage(error)}`);
          return null;
        });
      if (reported) {
        log(
          reported.question.status === 'answered'
            ? `run ${run.id} question was answered by Provon`
            : `run ${run.id} is waiting for a team answer`,
        );
      }
    } else if (exit.error || exit.code !== 0 || streamError) {
      const reason = gitPush.isTerminalAuthenticationFailure
        ? 'git_push_authentication'
        : exit.error
          ? 'spawn_failed'
          : streamError
            ? 'agent_error'
            : 'agent_exit_nonzero';
      const message =
        streamError ??
        (exit.error
          ? `Could not start ${slot.adapter.label}: ${errorMessage(exit.error)}`
          : stderrTail.trim() ||
            `${slot.adapter.label} exited with code ${exit.code ?? 'unknown'}.`);
      await slot.api
        .failRun(
          slot.token,
          projectId,
          runnerId,
          run.id,
          run.attempts,
          reason,
          message,
          await checkpointFor(),
        )
        .catch((error: unknown) => {
          log(`run ${run.id}: fail report failed: ${errorMessage(error)}`);
        });
    } else if (gitPush.isTerminalAuthenticationFailure) {
      await slot.api
        .failRun(
          slot.token,
          projectId,
          runnerId,
          run.id,
          run.attempts,
          'git_push_authentication',
          'Git rejected authentication during the last push.',
          await checkpointFor(),
        )
        .catch((error: unknown) => {
          log(`run ${run.id}: could not report blocked push: ${errorMessage(error)}`);
        });
    } else {
      await slot.api
        .completeRun(slot.token, projectId, runnerId, run.id, run.attempts, {
          ...(await checkpointFor()),
          ...(finalText ? { text: finalText } : {}),
        })
        .catch((error: unknown) => {
          log(`run ${run.id}: complete report failed: ${errorMessage(error)}`);
        });
    }
  } finally {
    await baseline?.cleanup();
    log(
      `run ${run.id} finished (${cancelled ? 'cancelled' : exit.code === 0 ? 'completed' : 'failed'})`,
    );
  }
}

async function refreshSlotModels(
  slot: RunnerSlot,
  env: Record<string, string | undefined>,
  deviceId: string,
  deviceName: string,
  log: (message: string) => void,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted || slot.adapter.launch.modelDiscovery === 'none') return;
  const baseEnv = { ...taskProcessEnv(env) };
  const probeEnv = slot.adapter.launchEnvironment?.(baseEnv) ?? baseEnv;
  const profile = slot.launchProfile;
  const result = await discoverAgentModels({
    adapter: slot.adapter,
    command: profile.command ?? slot.command,
    baseArgs: profile.arguments,
    env: probeEnv,
    signal,
  });
  if (signal.aborted) return;
  const modelDiscovery: RunnerModelDiscovery = {
    source: result.source,
    reason: result.reason ?? null,
  };
  const unchanged =
    sameRunnerModels(result.models, slot.models) &&
    result.agentVersion === slot.agentVersion &&
    modelDiscovery.source === slot.modelDiscovery.source &&
    modelDiscovery.reason === slot.modelDiscovery.reason;
  if (result.source !== 'probe') {
    log(
      `agent ${slot.adapter.id}: model discovery unavailable (${modelDiscovery.reason ?? 'unknown reason'}); reporting fallback models`,
    );
  }
  if (unchanged) return;
  try {
    const registered = await registerRunner(
      slot.api,
      slot.token,
      deviceId,
      deviceName,
      slot.adapter,
      result.models,
      result.agentVersion,
      modelDiscovery,
      slot.agentKeyId,
    );
    applyRunnerView(slot, registered.runner);
    log(
      result.source === 'probe'
        ? `agent ${slot.adapter.id}: using ${result.models.length} discovered models${result.agentVersion ? ` (CLI ${result.agentVersion})` : ''}`
        : `agent ${slot.adapter.id}: reported model discovery fallback`,
    );
  } catch (error) {
    log(`agent ${slot.adapter.id}: could not report discovered models: ${errorMessage(error)}`);
  }
}

function applyRunnerView(slot: RunnerSlot, runner: RegisteredRunnerView): void {
  slot.runnerId = runner.id;
  slot.models = runner.capabilities.models;
  slot.modelDiscovery = runner.capabilities.model_discovery;
  slot.agentVersion = runner.agent_version;
  slot.launchProfile = runner.launch_profile;
  slot.acceptingTasks = runner.accepting_tasks;
  slot.disconnectedAt = runner.disconnected_at;
  slot.maxConcurrentTasks = runner.max_concurrent_tasks;
  slot.wakeSeq = runner.wake_seq;
}

/** Execute one server-requested setup check and always report its success or actionable failure. */
export async function runTaskRunnerCheck(input: {
  api: RunnerApi;
  token: string;
  runnerId: string;
  adapter: DispatchableAgentAdapter;
  discoveredCommand: string;
  launchProfile: RunnerLaunchProfile;
  check: RunnerCheck;
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
}): Promise<void> {
  const { check, launchProfile } = input;
  const command = launchProfile.command ?? input.discoveredCommand;
  const report: { result: RunnerCheckResult | null; error: string | null } = {
    result: null,
    error: null,
  };
  try {
    validateAdditionalAgentArguments(input.adapter, launchProfile.arguments);
    const baseEnv = { ...taskProcessEnv(input.env) };
    const probeEnv = input.adapter.launchEnvironment?.(baseEnv) ?? baseEnv;
    const agentVersion = await readAgentCliVersion({
      command,
      baseArgs: launchProfile.arguments,
      env: probeEnv,
      timeoutMs: 5_000,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const discovery = await discoverAgentModels({
      adapter: input.adapter,
      command,
      baseArgs: launchProfile.arguments,
      env: probeEnv,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    report.result = {
      checked_command: command,
      agent_version: discovery.agentVersion ?? agentVersion,
      models: discovery.models,
      model_source: discovery.source,
      model_reason: discovery.reason ?? null,
    };
  } catch (error) {
    report.error = `Setup check failed for ${input.adapter.id} using "${command}": ${errorMessage(error)}. Verify the executable path and runner launch arguments.`;
  }
  await input.api.reportCheckResult(input.token, input.runnerId, check.id, report);
}

export function dispatchRunnerCheck(
  slot: RunnerSlot,
  check: RunnerCheck,
  env: Record<string, string | undefined>,
  log: (message: string) => void,
  signal: AbortSignal,
): void {
  if (slot.inFlightChecks.has(check.id)) return;
  slot.inFlightChecks.add(check.id);
  void runTaskRunnerCheck({
    api: slot.api,
    token: slot.token,
    runnerId: slot.runnerId,
    adapter: slot.adapter,
    discoveredCommand: slot.command,
    launchProfile: slot.launchProfile,
    check,
    env,
    signal,
  })
    .catch((error: unknown) => {
      log(`runner check ${check.id} result report failed: ${errorMessage(error)}`);
    })
    .finally(() => {
      slot.inFlightChecks.delete(check.id);
    });
}

export function runnerHeartbeatIntervalMs(suggestedMs: number, hasActiveTasks: boolean): number {
  const proposed =
    Number.isFinite(suggestedMs) && suggestedMs > 0
      ? suggestedMs
      : TASK_RUNNER_HEARTBEAT_INTERVAL_MS;
  const serverDelay = Math.max(HEARTBEAT_TICK_MS, proposed);
  return Math.min(
    serverDelay,
    hasActiveTasks ? ACTIVE_TASK_HEARTBEAT_INTERVAL_MS : TASK_RUNNER_HEARTBEAT_INTERVAL_MS,
  );
}

async function runHeartbeatLoop(
  slots: RunnerSlot[],
  paths: RunnerPaths,
  keyStore: Awaited<ReturnType<typeof readRunnerKeys>>,
  deviceId: string,
  deviceName: string,
  env: Record<string, string | undefined>,
  log: (message: string) => void,
  signal: AbortSignal,
  persistState: () => Promise<void>,
  hasActiveTasks: () => boolean,
): Promise<void> {
  const startedAt = Date.now();
  const lastHeartbeatAt = new Map(slots.map((slot) => [slot, startedAt]));
  while (!signal.aborted) {
    await delay(HEARTBEAT_TICK_MS, signal);
    if (signal.aborted) return;
    const now = Date.now();
    for (const slot of slots) {
      const interval = runnerHeartbeatIntervalMs(slot.nextHeartbeatMs, hasActiveTasks());
      if (now - (lastHeartbeatAt.get(slot) ?? startedAt) < interval) continue;
      lastHeartbeatAt.set(slot, now);
      try {
        const result = await slot.api.heartbeat(slot.token, slot.runnerId);
        slot.nextHeartbeatMs = result.next_heartbeat_ms;
        applyRunnerView(slot, result.runner);
        for (const runId of result.cancel_run_ids) slot.cancelRun.get(runId)?.();
        if (result.check) dispatchRunnerCheck(slot, result.check, env, log, signal);
      } catch (error) {
        if (error instanceof CliApiError && error.status === 404) {
          try {
            const registered = await registerRunner(
              slot.api,
              slot.token,
              deviceId,
              deviceName,
              slot.adapter,
              slot.models,
              slot.agentVersion,
              slot.modelDiscovery,
              slot.agentKeyId,
            );
            applyRunnerView(slot, registered.runner);
            slot.abort.abort();
            await persistState();
            await refreshSlotModels(slot, env, deviceId, deviceName, log, signal);
            log(`runner for ${slot.adapter.id} re-registered as ${slot.runnerId}`);
          } catch (registerError) {
            log(
              `runner re-registration failed for ${slot.adapter.id}: ${errorMessage(registerError)}`,
            );
          }
          continue;
        }
        if (error instanceof CliApiError && error.status === 401 && slot.profileName) {
          // Stored runner key revoked: forget it so the next start re-provisions.
          delete keyStore.keys[slot.profileName];
          await writeRunnerKeys(paths, keyStore);
        }
        log(`heartbeat failed for runner ${slot.runnerId}: ${errorMessage(error)}`);
      }
    }
  }
}

/**
 * Per-process trace attribution and credential override for a task run.
 *
 * `taskProcessEnv` strips ambient `PROVON_*` values first; the runner then pins
 * this run's task/run ids and the task project's own credentials so hook-based
 * agents report to this project even when their installed hook config was baked
 * with another project or an older API key. Guard and trace hooks read
 * `PROVON_TASK_TRACE_CONFIG` ahead of `PROVON_TRACE_CONFIG`, so this config is
 * the complete task-run contract and keeps memory injection on like the
 * default install and the dsh headless plugin patch.
 */
export function taskTelemetryEnvironment(
  slot: Pick<RunnerSlot, 'apiUrl' | 'agentToken'>,
  run: Pick<AgentTaskRunClaim, 'task_id' | 'id' | 'project_id'>,
): Record<string, string> {
  return {
    [TASK_ID_ENV]: run.task_id,
    [TASK_RUN_ID_ENV]: run.id,
    [TASK_TRACE_CONFIG_ENV]: JSON.stringify({
      project_id: run.project_id,
      api_key: slot.agentToken,
      api_url: slot.apiUrl,
      guard_fail_mode: 'open',
      memory_mode: 'inject',
    }),
  };
}

function truncatePayload(payload: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    result[key] =
      typeof value === 'string' && value.length > MAX_MESSAGE_TEXT_CHARS
        ? `${value.slice(0, MAX_MESSAGE_TEXT_CHARS)}…`
        : value;
  }
  return result;
}

function killProcessGroup(pid: number, signalName: NodeJS.Signals): void {
  try {
    process.kill(-pid, signalName);
  } catch {
    try {
      process.kill(pid, signalName);
    } catch {
      // The process already exited.
    }
  }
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

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}
