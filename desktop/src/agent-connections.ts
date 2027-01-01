import { readFile } from 'node:fs/promises';
import { homedir, hostname as osHostname } from 'node:os';
import { dirname, join, sep } from 'node:path';
import type {
  CreatedProjectApiKey,
  ProjectApiKeysView,
  WorkspaceSummary,
} from '@provon/api/workbench/api-types';
import {
  snapshotFiles,
  restoreFiles,
  type AgentConnectionsState,
  type ConnectionStateStore,
  type DeviceKeyRecord,
} from './connection-state.js';

export type AgentPresence = 'installed' | 'config-only' | 'not-found';

/** Capabilities granted to the organization device key created by the desktop. */
const DESKTOP_DEVICE_KEY_CAPABILITIES = [
  'guard:invoke',
  'telemetry:ingest',
  'tasks:run',
  'memory:read',
  'memory:write',
  'guides:read',
] as const;

interface HookInstallationStatus {
  presence: AgentPresence;
  connectable: boolean;
  guard: { installed: boolean; path: string | null };
  trace: { installed: boolean; path: string | null };
  binding: AgentBinding | null;
}

export interface HookEditionStatus extends HookInstallationStatus {
  edition: string;
  label: string;
}

export interface HookAgentStatus extends HookInstallationStatus {
  agent: string;
  target: string;
  editions: HookEditionStatus[];
  selectedEdition: string | null;
}

export interface DshProfileStatus {
  profile: string;
  bundleInstalled: boolean;
  keyConfigured: boolean;
  apiOrigin: string | null;
  orgId: string | null;
  mode: string | null;
  guardFailMode: string | null;
  configPath: string | null;
  manifestPath: string | null;
  lockfilePath: string | null;
}

export interface DshPluginStatus {
  presence: AgentPresence;
  connectable: boolean;
  cliAvailable: boolean;
  profiles: string[];
  selectedProfile: string | null;
  bundleInstalled: boolean;
  keyConfigured: boolean;
  apiOrigin: string | null;
  orgId: string | null;
  mode: string | null;
  guardFailMode: string | null;
  profileStatuses: DshProfileStatus[];
}

export interface AgentProfileConnection {
  profile: string;
  installed: boolean;
  organizationId: string | null;
  apiUrl: string | null;
  configPath: string | null;
}

export interface AgentEditionConnection {
  edition: string;
  label: string;
  presence: AgentPresence;
  connectable: boolean;
  installed: boolean;
  organizationId: string | null;
  apiUrl: string | null;
  configPath: string | null;
}

export interface AgentConnection {
  agent: string;
  presence: AgentPresence;
  connectable: boolean;
  installed: boolean;
  /** Organization the installed integration authenticates against. */
  organizationId: string | null;
  apiUrl: string | null;
  /** Injected hook/plugin location with the home directory compacted to `~`. */
  configPath: string | null;
  profile?: string | null;
  profiles?: AgentProfileConnection[];
  edition?: string | null;
  editions?: AgentEditionConnection[];
}

export interface LocalAgentConnection {
  agent: string;
  organizationId: string | null;
}

export interface WorkspaceOrganizationRef {
  id: string;
  slug: string;
  name: string;
}

export interface AgentConnectionsView {
  agents: AgentConnection[];
  organization: WorkspaceOrganizationRef | null;
  workspaceError: string | null;
  scanError: string | null;
  signedOut: boolean;
}

export interface ConnectionDeps {
  api(path: string, init?: RequestInit): Promise<Response>;
  cli: <T>(args: string[], env?: Record<string, string>) => Promise<T>;
  stateStore: ConnectionStateStore;
  cliConfigPath: string;
  apiOrigin: string;
  hostname?: string;
}

export interface ConnectAgentsInput {
  organizationRef: string;
  agents: readonly string[];
  /** Harness profile chosen for an agent, e.g. `deepseek-harness` → `web`. */
  profiles?: Record<string, string>;
  /** Hook configuration edition chosen for an agent, e.g. `workbuddy` → `international`. */
  editions?: Record<string, string>;
}

export interface DisconnectAgentsInput {
  agents: readonly string[];
  organizationRef?: string | null;
  profiles?: Record<string, string>;
  editions?: Record<string, string>;
}

interface HookStatusPayload {
  agents: HookAgentStatus[];
}

interface PluginStatusPayload {
  dsh: DshPluginStatus;
}

interface HookInstallPayload {
  installed?: unknown[];
  skipped?: unknown[];
}

interface DshInstallPayload {
  profile?: string | null;
  installed?: boolean;
  verified?: boolean;
}

interface AgentBinding {
  orgId: string;
  apiUrl: string | null;
}

interface ManagedInstallationStatus {
  installed: boolean;
  binding: AgentBinding | null;
  configPath: string | null;
  snapshotPaths: string[];
}

interface ManagedProfileStatus extends ManagedInstallationStatus {
  profile: string;
}

interface ManagedEditionStatus extends ManagedInstallationStatus {
  edition: string;
  label: string;
  presence: AgentPresence;
  connectable: boolean;
}

interface ManagedAgentStatus extends ManagedInstallationStatus {
  agent: string;
  presence: AgentPresence;
  connectable: boolean;
  profiles?: ManagedProfileStatus[];
  selectedProfile?: string | null;
  editions?: ManagedEditionStatus[];
  selectedEdition?: string | null;
}

interface AgentStatusScan {
  statuses: ManagedAgentStatus[];
  hookError: string | null;
  pluginError: string | null;
}

interface AgentActionTarget {
  status: ManagedAgentStatus;
  profile: string | null;
  edition: string | null;
}

/**
 * Lists each supported agent together with the organization its installed
 * integration points at (from `provon hook status` and `provon plugin status
 * dsh`, not the CLI profile). Connected agents are organization-bound.
 */
export async function listConnections(
  deps: ConnectionDeps,
  organizationRef?: string | null,
): Promise<AgentConnectionsView> {
  const scan = await scanAgentStatuses(deps);
  const agents = scan.statuses.map(toAgentConnection);
  let organization: WorkspaceOrganizationRef | null = null;
  let workspaceError: string | null = null;
  let signedOut = false;
  try {
    const workspace = await fetchWorkspace(deps);
    if (organizationRef) {
      organization = findOrganization(workspace, organizationRef);
      if (!organization) workspaceError = 'Open an organization you can access to manage agents.';
    } else if ((workspace.organizations ?? []).length === 1 && workspace.organizations) {
      const only = workspace.organizations[0]!;
      organization = { id: only.id, slug: only.slug, name: only.name };
    }
  } catch (error) {
    if (error instanceof WorkspaceSignInRequiredError) signedOut = true;
    else workspaceError = errorMessage(error);
  }
  return { agents, organization, workspaceError, scanError: scanError(scan), signedOut };
}

/**
 * Projects the installed local integrations from a full connections view so the
 * Workbench can preview them without loading the workspace.
 */
export function localAgentConnections(agents: readonly AgentConnection[]): LocalAgentConnection[] {
  const connections = new Map<string, LocalAgentConnection>();
  for (const agent of agents) {
    const installations = agent.editions?.length
      ? agent.editions
      : agent.profiles?.length
        ? agent.profiles
        : [agent];
    for (const installation of installations) {
      if (!installation.installed) continue;
      const organizationId = installation.organizationId;
      connections.set(JSON.stringify([agent.agent, organizationId]), {
        agent: agent.agent,
        organizationId,
      });
    }
  }
  return [...connections.values()];
}

/** Lists the agents whose Provon integration is currently installed on this computer. */
export async function listLocalAgentConnections(
  deps: ConnectionDeps,
): Promise<LocalAgentConnection[]> {
  const scan = await scanAgentStatuses(deps);
  const failure = scanError(scan);
  if (failure) throw new Error(failure);
  return localAgentConnections(scan.statuses.map(toAgentConnection));
}

/** Refreshes the Workbench inventory from the installed hooks and plugins. */
export async function syncDeviceAgentConnections(
  deps: ConnectionDeps,
): Promise<LocalAgentConnection[] | null> {
  const state = await deps.stateStore.read();
  if (Object.keys(state.keys).length === 0) return null;
  const scan = await scanAgentStatuses(deps);
  await reportDeviceAgentConnections(deps, scan, state);
  return scanError(scan) ? null : localAgentConnections(scan.statuses.map(toAgentConnection));
}

async function reportDeviceAgentConnections(
  deps: ConnectionDeps,
  scan: AgentStatusScan,
  state: AgentConnectionsState,
): Promise<void> {
  // An incomplete local scan must not erase a device's last verified inventory.
  if (scanError(scan) || undiscoveredManagedEdition(scan, state)) return;
  let runnerStatus: { deviceId: string | null; deviceName: string | null };
  try {
    runnerStatus = await deps.cli<{ deviceId: string | null; deviceName: string | null }>([
      'runner',
      'status',
    ]);
  } catch (error) {
    console.warn('[desktop] runner device identity unavailable:', errorMessage(error));
    return;
  }
  const deviceId = runnerStatus.deviceId?.trim() ?? '';
  if (!deviceId) {
    console.warn('[desktop] runner status did not return a device id; connection sync skipped');
    return;
  }
  const byOrganization = new Map<string, Set<string>>();
  const apiOrigin = deps.apiOrigin.replace(/\/+$/, '');
  for (const agent of scan.statuses) {
    const installations = agent.editions?.length
      ? agent.editions
      : agent.profiles?.length
        ? agent.profiles
        : [agent];
    for (const { installed, binding } of installations) {
      if (!installed || !binding || binding.apiUrl?.replace(/\/+$/, '') !== apiOrigin) {
        continue;
      }
      const agents = byOrganization.get(binding.orgId) ?? new Set<string>();
      agents.add(agent.agent);
      byOrganization.set(binding.orgId, agents);
    }
  }
  const deviceName =
    (runnerStatus.deviceName ?? deps.hostname ?? osHostname()).trim().slice(0, 100) || 'Desktop';
  await Promise.all(
    Object.entries(state.keys).map(([organizationId, key]) =>
      putDeviceAgentConnections(deps, key, deviceId, deviceName, [
        ...(byOrganization.get(organizationId) ?? []),
      ]),
    ),
  );
}

async function putDeviceAgentConnections(
  deps: ConnectionDeps,
  key: DeviceKeyRecord,
  deviceId: string,
  deviceName: string,
  agents: string[],
): Promise<void> {
  try {
    const response = await deps.api('/v1/agent-connections', {
      method: 'PUT',
      credentials: 'omit',
      headers: {
        authorization: `Bearer ${key.secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ device_id: deviceId, deviceName, agents }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    console.warn('[desktop] agent connection sync failed:', errorMessage(error));
  }
}

/**
 * Connects the selected agents to one cloud organization.
 *
 * Local files (selected hook configs, dsh profile config, and the desktop CLI
 * profile) are snapshotted first. Any failure restores them and revokes a newly
 * created key, so a failed switch leaves the previous working connection
 * intact. Keys are reused per organization and unreferenced desktop keys are
 * revoked after success.
 */
export async function connectAgents(
  deps: ConnectionDeps,
  input: ConnectAgentsInput,
): Promise<AgentConnectionsView> {
  const selected = normalizeAgents(input.agents);
  if (selected.length === 0) throw new Error('Select at least one agent to connect.');

  const workspace = await fetchWorkspace(deps);
  const organization = findOrganization(workspace, input.organizationRef);
  if (!organization) throw new Error('Open an organization you can access and try again.');

  const scan = await scanAgentStatuses(deps);
  const targets = selected.map((agent): AgentActionTarget => {
    const status = requireScannedAgent(scan, agent);
    const profile = status.profiles ? chooseProfile(status, input.profiles?.[agent]) : null;
    const edition = chooseEdition(status, input.editions?.[agent]);
    const connectable = edition ? editionEntry(status, edition)?.connectable : status.connectable;
    if (!connectable) throw new Error(`${agent} cannot be connected with this local installation.`);
    return { status, profile, edition };
  });

  const snapshotPaths = new Set<string>([deps.cliConfigPath, deps.stateStore.filePath]);
  for (const target of targets) {
    for (const path of installationFor(target)?.snapshotPaths ?? []) snapshotPaths.add(path);
  }
  const snapshots = await snapshotFiles([...snapshotPaths]);

  const state = await deps.stateStore.read();
  const key = await resolveOrganizationKey(deps, organization, state.keys[organization.id]);
  const newlyInstalledDshProfiles: Array<string | null> = [];
  let installed = false;
  try {
    // The key authenticates the integration. The organization ID labels the local connection.
    const installEnv = {
      PROVON_ORG_ID: organization.id,
      PROVON_API_KEY: key.secret,
      PROVON_API_URL: deps.apiOrigin,
    };
    const dshTargets = targets.filter(({ status }) => status.profiles);
    for (const group of hookCommandGroups(targets)) {
      const result = await deps.cli<HookInstallPayload>(
        ['hook', 'install', ...group.args],
        installEnv,
      );
      if (result.skipped?.length || result.installed?.length !== group.count * 2) {
        throw new Error(
          'Some hooks could not be installed. Check the agent configuration and retry.',
        );
      }
    }
    for (const target of dshTargets) {
      const { status: entry, profile } = target;
      const result = await deps.cli<DshInstallPayload>(
        ['plugin', 'install', 'dsh', ...(profile ? ['--dsh-profile', profile] : [])],
        installEnv,
      );
      if (
        result?.installed &&
        (result.profile ? !profileWasInstalled(entry, result.profile) : true)
      ) {
        newlyInstalledDshProfiles.push(result.profile ?? null);
      }
      if (!result?.installed || !result?.verified) {
        throw new Error(
          'The DeepSeek Harness plugin could not be installed. Check the dsh profile and retry.',
        );
      }
      if (profile && result.profile && result.profile !== profile) {
        throw new Error(
          `DeepSeek Harness was installed into an unexpected profile: ${result.profile}.`,
        );
      }
      if (result.profile) target.profile = result.profile;
    }
    installed = true;
    await deps.cli(['auth', 'token', 'set', '--org', organization.id], {
      PROVON_API_KEY: key.secret,
      PROVON_API_URL: deps.apiOrigin,
    });
    const profiles = { ...state.profiles };
    const editions = { ...state.editions };
    for (const {
      status: { agent },
      profile,
      edition,
    } of targets) {
      if (profile) profiles[agent] = [...new Set([...(profiles[agent] ?? []), profile])];
      if (edition) editions[agent] = [...new Set([...(editions[agent] ?? []), edition])];
    }
    await deps.stateStore.write({
      version: 1,
      keys: {
        ...state.keys,
        [organization.id]: { keyId: key.keyId, secret: key.secret, name: key.name },
      },
      agents: [...new Set([...state.agents, ...selected])],
      profiles,
      editions,
    });
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const profile of newlyInstalledDshProfiles) {
      try {
        await deps.cli([
          'plugin',
          'uninstall',
          'dsh',
          ...(profile ? ['--dsh-profile', profile] : []),
        ]);
      } catch (uninstallError) {
        rollbackErrors.push(
          profile
            ? `remove DeepSeek Harness plugin from ${profile}: ${errorMessage(uninstallError)}`
            : `remove DeepSeek Harness plugin: ${errorMessage(uninstallError)}`,
        );
      }
    }
    if (installed || snapshots.length > 0) {
      try {
        await restoreFiles(snapshots);
      } catch (restoreError) {
        rollbackErrors.push(`restore local files: ${errorMessage(restoreError)}`);
      }
    }
    if (key.created) {
      try {
        const revoked = await deps.api(
          `/v1/organizations/${encodeURIComponent(organization.id)}/api-keys/${encodeURIComponent(key.keyId)}`,
          { method: 'DELETE' },
        );
        if (!revoked.ok && revoked.status !== 404) {
          rollbackErrors.push(`revoke new key (HTTP ${revoked.status})`);
        }
      } catch (revokeError) {
        rollbackErrors.push(`revoke new key: ${errorMessage(revokeError)}`);
      }
    }
    const suffix = rollbackErrors.length
      ? ` Cleanup also failed: ${rollbackErrors.join('; ')}.`
      : ' The previous connection was kept.';
    throw new Error(`${errorMessage(error)}${suffix}`);
  }

  await pruneUnusedKeys(deps, organization.id).catch((error) => {
    console.warn('[desktop] unused key cleanup failed', error);
  });
  // The bundled CLI owns the local task runner; starting it is idempotent and
  // only makes this computer claimable for dispatched tasks.
  await deps.cli(['runner', 'start']).catch((error) => {
    console.warn('[desktop] task runner start failed', error);
  });
  return listConnections(deps, organization.id);
}

/**
 * Removes Provon integrations from the selected agents and keeps the desktop
 * CLI profile and device keys consistent with whatever remains installed.
 */
export async function disconnectAgents(
  deps: ConnectionDeps,
  input: DisconnectAgentsInput,
): Promise<AgentConnectionsView> {
  const selected = normalizeAgents(input.agents);
  if (selected.length === 0) throw new Error('Select at least one agent to disconnect.');

  const scan = await scanAgentStatuses(deps);
  const targets = selected.map((agent): AgentActionTarget => {
    const status = requireScannedAgent(scan, agent);
    return {
      status,
      profile: status.profiles ? chooseProfile(status, input.profiles?.[agent]) : null,
      edition: chooseEdition(status, input.editions?.[agent]),
    };
  });
  return disconnectTargets(
    deps,
    targets.filter((target) => installationFor(target)?.installed),
    input.organizationRef ?? null,
  );
}

async function disconnectTargets(
  deps: ConnectionDeps,
  targets: readonly AgentActionTarget[],
  organizationRef: string | null,
): Promise<AgentConnectionsView> {
  if (targets.length === 0) return listConnections(deps, organizationRef);

  const snapshotPaths = new Set<string>([deps.cliConfigPath, deps.stateStore.filePath]);
  for (const target of targets) {
    for (const path of installationFor(target)?.snapshotPaths ?? []) snapshotPaths.add(path);
  }
  const snapshots = await snapshotFiles([...snapshotPaths]);

  try {
    for (const group of hookCommandGroups(targets)) {
      const result = await deps.cli<{ skipped?: unknown[] }>(['hook', 'uninstall', ...group.args]);
      if (result.skipped?.length) throw new Error('Some hooks could not be removed.');
    }
    for (const target of targets.filter((entry) => Boolean(entry.status.profiles))) {
      await deps.cli([
        'plugin',
        'uninstall',
        'dsh',
        ...(target.profile ? ['--dsh-profile', target.profile] : []),
      ]);
    }
    const after = await scanAgentStatuses(deps);
    const stillInstalled = targets.filter((target) => {
      const entry = requireScannedAgent(after, target.status.agent);
      const installation = installationFor({ ...target, status: entry });
      return !installation || installation.installed;
    });
    if (stillInstalled.length > 0) {
      const labels = stillInstalled.map(({ status, profile, edition }) => {
        const variant = profile ?? edition;
        return variant ? `${status.agent} (${variant})` : status.agent;
      });
      throw new Error(`Could not remove the Provon integration for ${labels.join(', ')}.`);
    }
    await forgetManagedAgents(deps, targets);
    await syncProfileAndKeys(deps, after);
    await reconcileTaskRunner(deps, after);
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const target of targets) {
      if (!target.status.profiles || !target.profile) continue;
      try {
        await deps.cli(['plugin', 'install', 'dsh', '--dsh-profile', target.profile]);
      } catch (reinstallError) {
        rollbackErrors.push(
          `restore DeepSeek Harness plugin in ${target.profile}: ${errorMessage(reinstallError)}`,
        );
      }
    }
    try {
      await restoreFiles(snapshots);
    } catch (restoreError) {
      rollbackErrors.push(`restore local files: ${errorMessage(restoreError)}`);
    }
    const suffix = rollbackErrors.length
      ? ` Cleanup also failed: ${rollbackErrors.join('; ')}.`
      : ' The previous connection was kept.';
    throw new Error(`${errorMessage(error)}${suffix}`);
  }

  return listConnections(deps, organizationRef);
}

/**
 * Keeps the bundled task runner aligned with the integrations still bound to an
 * organization: restart it when agents remain so removed agents lose their
 * runner slot, and stop it when none remain so a disconnected agent cannot
 * claim tasks through an already running daemon.
 */
async function reconcileTaskRunner(deps: ConnectionDeps, scan: AgentStatusScan): Promise<void> {
  const state = await deps.stateStore.read();
  const remaining = boundOrganizations(scan, state).organizations;
  if (remaining.size > 0) {
    await deps.cli(['runner', 'start']).catch((error) => {
      console.warn('[desktop] task runner restart failed', error);
    });
    return;
  }
  await deps.cli(['runner', 'stop']).catch((error) => {
    console.warn('[desktop] task runner stop failed', error);
  });
}

/**
 * Lists agents this app connected whose integrations are still installed,
 * without consulting the cloud API, so sign-out only disconnects what the
 * desktop app manages and leaves integrations installed from a terminal
 * untouched.
 */
export async function listDesktopManagedAgents(deps: ConnectionDeps): Promise<string[]> {
  const targets = await desktopManagedTargets(deps);
  return [...new Set(targets.map(({ status }) => status.agent))];
}

export async function disconnectDesktopManagedAgents(
  deps: ConnectionDeps,
): Promise<AgentConnectionsView> {
  return disconnectTargets(deps, await desktopManagedTargets(deps), null);
}

async function desktopManagedTargets(deps: ConnectionDeps): Promise<AgentActionTarget[]> {
  const state = await deps.stateStore.read();
  if (state.agents.length === 0) return [];
  const scan = await scanAgentStatuses(deps);
  return state.agents.flatMap((agent): AgentActionTarget[] => {
    const status = requireScannedAgent(scan, agent);
    const undiscovered = (state.editions[agent] ?? []).find(
      (edition) => !editionEntry(status, edition),
    );
    if (undiscovered) {
      throw new Error(
        `Could not locate the managed ${agent} edition (${undiscovered}). Restore the agent's configuration environment and try again.`,
      );
    }
    const targets: AgentActionTarget[] = status.profiles
      ? (state.profiles[agent] ?? []).map((profile) => ({ status, profile, edition: null }))
      : status.editions?.length
        ? (state.editions[agent] ?? []).map((edition) => ({ status, profile: null, edition }))
        : [{ status, profile: null, edition: null }];
    return targets.filter((target) => installationFor(target)?.installed);
  });
}

/**
 * Removes desktop sign-out credentials while keeping device keys that an
 * integration installed outside this app (for example from a terminal) still
 * reports to. The CLI profile is cleared and keys not referenced by any
 * installed integration are revoked; remote revocation is best-effort so
 * signing out works even when the network is unavailable.
 */
export async function clearDesktopCredentials(deps: ConnectionDeps): Promise<void> {
  const state = await deps.stateStore.read();
  const scan = await scanAgentStatuses(deps);
  const bound = boundOrganizations(scan, state);
  const ownershipKnown = !scanError(scan) && !undiscoveredManagedEdition(scan, state);
  await reportDeviceAgentConnections(deps, scan, state);
  await deps.cli(['auth', 'logout']).catch((error) => {
    console.warn('[desktop] CLI profile cleanup failed', error);
  });
  const retainedKeys: Record<string, DeviceKeyRecord> = {};
  for (const [organizationId, key] of Object.entries(state.keys)) {
    if (!bound.known || bound.organizations.has(organizationId)) {
      retainedKeys[organizationId] = key;
      continue;
    }
    await deps
      .api(
        `/v1/organizations/${encodeURIComponent(organizationId)}/api-keys/${encodeURIComponent(key.keyId)}`,
        { method: 'DELETE' },
      )
      .catch((error) => {
        console.warn('[desktop] device key revocation failed', error);
      });
  }
  if (
    (ownershipKnown &&
      (state.agents.length > 0 ||
        Object.keys(state.profiles).length > 0 ||
        Object.keys(state.editions).length > 0)) ||
    Object.keys(state.keys).length !== Object.keys(retainedKeys).length
  ) {
    await deps.stateStore.write({
      ...state,
      keys: retainedKeys,
      ...(ownershipKnown ? { agents: [], profiles: {}, editions: {} } : {}),
    });
  }
}

const DSH_AGENT = 'deepseek-harness';

async function scanAgentStatuses(deps: ConnectionDeps): Promise<AgentStatusScan> {
  const [hooks, plugin] = await Promise.allSettled([
    deps.cli<HookStatusPayload>(['hook', 'status']).then(hookStatuses),
    deps.cli<PluginStatusPayload>(['plugin', 'status', 'dsh']).then(({ dsh }) => dshStatus(dsh)),
  ]);
  return {
    statuses: [
      ...(hooks.status === 'fulfilled' ? hooks.value : []),
      ...(plugin.status === 'fulfilled' ? [plugin.value] : []),
    ],
    hookError:
      hooks.status === 'rejected'
        ? `Could not scan hook agents: ${errorMessage(hooks.reason)}`
        : null,
    pluginError:
      plugin.status === 'rejected'
        ? `Could not scan DeepSeek Harness: ${errorMessage(plugin.reason)}`
        : null,
  };
}

function scanError(scan: AgentStatusScan): string | null {
  return [scan.hookError, scan.pluginError].filter(Boolean).join('\n') || null;
}

function requireScannedAgent(scan: AgentStatusScan, agent: string): ManagedAgentStatus {
  const failure = agent === DSH_AGENT ? scan.pluginError : scan.hookError;
  if (failure) throw new Error(failure);
  const status = scan.statuses.find((entry) => entry.agent === agent);
  if (!status) throw new Error(`Unknown agent: ${agent}.`);
  return status;
}

function checkPresence(entry: { presence: AgentPresence; connectable: boolean }): void {
  if (
    !entry ||
    !['installed', 'config-only', 'not-found'].includes(entry.presence) ||
    typeof entry.connectable !== 'boolean'
  ) {
    throw new Error('The bundled CLI returned an invalid agent presence.');
  }
}

function hookInstallation(agent: string, entry: HookInstallationStatus): ManagedInstallationStatus {
  checkPresence(entry);
  const { guard, trace } = entry;
  if (
    ![guard, trace].every(
      (component) =>
        component &&
        typeof component.installed === 'boolean' &&
        (component.path === null || typeof component.path === 'string'),
    ) ||
    entry.binding === undefined
  ) {
    throw new Error(`The bundled CLI returned an invalid hook status for ${agent}.`);
  }
  const paths = [guard.path, trace.path];
  return {
    installed: guard.installed || trace.installed,
    binding: entry.binding,
    configPath: compactHomePath(commonConfigPath(paths)),
    snapshotPaths: hookSnapshotPaths(agent, paths),
  };
}

function hookStatuses({ agents }: HookStatusPayload): ManagedAgentStatus[] {
  if (!Array.isArray(agents) || agents.length === 0) {
    throw new Error('The bundled CLI did not return hook agent statuses.');
  }
  const seenAgents = new Set<string>();
  return agents.map((entry) => {
    const { agent, presence, connectable, selectedEdition } = entry;
    if (!agent || agent === DSH_AGENT || seenAgents.has(agent) || !Array.isArray(entry.editions)) {
      throw new Error('The bundled CLI returned an invalid hook agent.');
    }
    seenAgents.add(agent);
    const seenEditions = new Set<string>();
    const editions: ManagedEditionStatus[] = entry.editions.map((edition) => {
      if (!edition.edition || !edition.label || seenEditions.has(edition.edition)) {
        throw new Error(`The bundled CLI returned an invalid edition for ${agent}.`);
      }
      seenEditions.add(edition.edition);
      return {
        edition: edition.edition,
        label: edition.label,
        presence: edition.presence,
        connectable: edition.connectable,
        ...hookInstallation(agent, edition),
      };
    });
    if (selectedEdition !== null && !seenEditions.has(selectedEdition)) {
      throw new Error(`The bundled CLI did not identify the selected edition for ${agent}.`);
    }
    return {
      agent,
      presence,
      connectable,
      editions,
      selectedEdition,
      ...hookInstallation(agent, entry),
    };
  });
}

/**
 * One injected location for display: shared config files resolve to the file;
 * extension hosts that generate one file per component collapse to their
 * shared directory.
 */
function commonConfigPath(paths: readonly (string | null | undefined)[]): string | null {
  const unique = [...new Set(paths.filter((value): value is string => Boolean(value)))];
  if (unique.length === 0) return null;
  if (unique.length === 1) return unique[0]!;
  const directories = new Set(unique.map((file) => dirname(file)));
  return directories.size === 1 ? [...directories][0]! : unique[0]!;
}

function compactHomePath(file: string | null): string | null {
  if (!file) return null;
  const home = homedir();
  if (file === home) return '~';
  return file.startsWith(`${home}${sep}`) ? `~${file.slice(home.length)}` : file;
}

/**
 * Some hook integrations rewrite files beside the component config reported by
 * `provon hook status`. Codex keeps its hook trust hashes in `config.toml` next
 * to `hooks.json`, and Hermes generates wrapper scripts that bake the project
 * key under `agent-hooks/` beside `config.yaml`; a rollback that restores only
 * the reported config would leave the previous commands untrusted or the new
 * key behind in a wrapper script.
 */
const HOOK_COMPANION_FILES: Record<string, (componentPath: string) => string[]> = {
  codex: (componentPath) => [join(dirname(componentPath), 'config.toml')],
  hermes: (componentPath) => {
    const scripts = join(dirname(componentPath), 'agent-hooks');
    return [join(scripts, 'provon-guard.sh'), join(scripts, 'provon-trace.sh')];
  },
};

function hookSnapshotPaths(agent: string, componentPaths: readonly (string | null)[]): string[] {
  const files = new Set<string>();
  for (const componentPath of componentPaths) {
    if (!componentPath) continue;
    files.add(componentPath);
    for (const companion of HOOK_COMPANION_FILES[agent]?.(componentPath) ?? []) {
      files.add(companion);
    }
  }
  return [...files];
}

function dshStatus(status: DshPluginStatus): ManagedAgentStatus {
  checkPresence(status);
  const profiles: ManagedProfileStatus[] = status.profileStatuses.map((entry) => ({
    profile: entry.profile,
    installed: entry.bundleInstalled,
    binding: entry.orgId ? { orgId: entry.orgId, apiUrl: entry.apiOrigin } : null,
    configPath: compactHomePath(entry.configPath),
    snapshotPaths: [entry.configPath, entry.manifestPath, entry.lockfilePath].filter(
      (path): path is string => Boolean(path),
    ),
  }));
  const selected = selectProfile(profiles, status.selectedProfile);
  if (selected) {
    return {
      agent: DSH_AGENT,
      presence: status.presence,
      connectable: status.connectable,
      installed: selected.installed,
      binding: selected.binding,
      configPath: selected.configPath,
      snapshotPaths: selected.snapshotPaths,
      profiles,
      selectedProfile: selected.profile,
    };
  }
  return {
    agent: DSH_AGENT,
    presence: status.presence,
    connectable: status.connectable,
    installed: status.bundleInstalled,
    binding: status.orgId ? { orgId: status.orgId, apiUrl: status.apiOrigin } : null,
    configPath: null,
    snapshotPaths: [],
    profiles,
    selectedProfile: status.selectedProfile,
  };
}

function selectProfile(
  profiles: readonly ManagedProfileStatus[],
  preferred: string | null | undefined,
): ManagedProfileStatus | undefined {
  if (preferred) {
    const match = profiles.find((entry) => entry.profile === preferred);
    if (match) return match;
  }
  return profiles.find((entry) => entry.installed) ?? profiles[0];
}

function chooseProfile(status: ManagedAgentStatus, preferred: string | undefined): string | null {
  const profiles = status.profiles ?? [];
  const requested = normalizeProfile(preferred);
  if (requested) {
    if (!profiles.some((entry) => entry.profile === requested)) {
      throw new Error(`Unknown DeepSeek Harness profile: ${requested}.`);
    }
    return requested;
  }
  if (profiles.length === 0) return null;
  return status.selectedProfile ?? profiles[0]!.profile;
}

function editionEntry(
  status: ManagedAgentStatus,
  edition: string,
): ManagedEditionStatus | undefined {
  return status.editions?.find((entry) => entry.edition === edition);
}

function chooseEdition(status: ManagedAgentStatus, preferred: string | undefined): string | null {
  const requested = preferred?.trim();
  if (requested) {
    if (!editionEntry(status, requested))
      throw new Error(`Unknown ${status.agent} edition: ${requested}.`);
    return requested;
  }
  if (!status.editions?.length) return null;
  if (status.selectedEdition) return status.selectedEdition;
  throw new Error(`Choose an edition of ${status.agent} first.`);
}

function installationFor({
  status,
  profile,
  edition,
}: AgentActionTarget): ManagedInstallationStatus | undefined {
  if (edition) return editionEntry(status, edition);
  if (profile) return status.profiles?.find((entry) => entry.profile === profile);
  return status;
}

/** A versioned target must remain pinned between scan, snapshot, and mutation. */
function hookCommandGroups(
  targets: readonly AgentActionTarget[],
): { args: string[]; count: number }[] {
  const unversioned: string[] = [];
  const groups: { args: string[]; count: number }[] = [];
  for (const { status, edition } of targets) {
    if (status.profiles) continue;
    if (edition) {
      groups.push({ args: ['--agent', status.agent, '--edition', edition], count: 1 });
    } else {
      unversioned.push(status.agent);
    }
  }
  if (unversioned.length > 0) {
    groups.unshift({ args: ['--agent', unversioned.join(',')], count: unversioned.length });
  }
  return groups;
}

function profileWasInstalled(status: ManagedAgentStatus, profile: string): boolean {
  return Boolean(status.profiles?.find((entry) => entry.profile === profile)?.installed);
}

function normalizeProfile(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeAgents(agents: readonly string[]): string[] {
  return [...new Set(agents.map((agent) => agent.trim()).filter(Boolean))];
}

async function forgetManagedAgents(
  deps: ConnectionDeps,
  targets: readonly AgentActionTarget[],
): Promise<void> {
  const state = await deps.stateStore.read();
  const nextAgents = new Set(state.agents);
  const profiles = { ...state.profiles };
  const editions = { ...state.editions };
  let changed = false;
  for (const {
    status: { agent },
    profile,
    edition,
  } of targets) {
    const variant = profile ?? edition;
    const ownership = profile ? profiles : editions;
    if (variant) {
      const current = ownership[agent] ?? [];
      const remaining = current.filter((entry) => entry !== variant);
      if (remaining.length === current.length) continue;
      changed = true;
      if (remaining.length > 0) {
        ownership[agent] = remaining;
        continue;
      }
      delete ownership[agent];
    }
    if (nextAgents.delete(agent)) changed = true;
  }
  if (!changed) return;
  await deps.stateStore.write({
    ...state,
    agents: state.agents.filter((agent) => nextAgents.has(agent)),
    profiles,
    editions,
  });
}

class WorkspaceSignInRequiredError extends Error {
  constructor() {
    super('Sign in to Provon to connect agents.');
  }
}

function toAgentConnection(entry: ManagedAgentStatus): AgentConnection {
  const connection: AgentConnection = {
    agent: entry.agent,
    presence: entry.presence,
    connectable: entry.connectable,
    installed: entry.installed,
    organizationId: entry.binding?.orgId ?? null,
    apiUrl: entry.binding?.apiUrl ?? null,
    configPath: entry.configPath,
  };
  if (entry.profiles) {
    connection.profile = entry.selectedProfile ?? null;
    connection.profiles = entry.profiles.map((profile) => ({
      profile: profile.profile,
      installed: profile.installed,
      organizationId: profile.binding?.orgId ?? null,
      apiUrl: profile.binding?.apiUrl ?? null,
      configPath: profile.configPath,
    }));
  }
  if (entry.editions) {
    connection.edition = entry.selectedEdition ?? null;
    connection.editions = entry.editions.map((edition) => ({
      edition: edition.edition,
      label: edition.label,
      presence: edition.presence,
      connectable: edition.connectable,
      installed: edition.installed,
      organizationId: edition.binding?.orgId ?? null,
      apiUrl: edition.binding?.apiUrl ?? null,
      configPath: edition.configPath,
    }));
  }
  return connection;
}

async function fetchWorkspace(deps: ConnectionDeps): Promise<WorkspaceSummary> {
  let response: Response;
  try {
    response = await deps.api('/v1/workspace');
  } catch {
    throw new Error('Could not load your workspace. Check your connection, then Refresh.');
  }
  if (!response.ok) {
    if (response.status === 401) throw new WorkspaceSignInRequiredError();
    throw new Error(`Could not load your workspace (HTTP ${response.status}).`);
  }
  return (await response.json()) as WorkspaceSummary;
}

function findOrganization(
  workspace: WorkspaceSummary,
  ref: string,
): WorkspaceOrganizationRef | null {
  const matches = (workspace.organizations ?? []).filter(
    (organization) => organization.id === ref || organization.slug === ref,
  );
  const organization = matches.length === 1 ? matches[0]! : null;
  return organization
    ? { id: organization.id, slug: organization.slug, name: organization.name }
    : null;
}

async function resolveOrganizationKey(
  deps: ConnectionDeps,
  organization: WorkspaceOrganizationRef,
  existing: DeviceKeyRecord | undefined,
): Promise<DeviceKeyRecord & { created: boolean }> {
  const endpoint = `/v1/organizations/${encodeURIComponent(organization.id)}/api-keys`;
  if (existing) {
    const listResponse = await deps.api(endpoint);
    if (listResponse.status === 401) {
      throw new WorkspaceSignInRequiredError();
    }
    if (!listResponse.ok) {
      throw new Error(
        `Could not verify the existing desktop key for ${organization.name} (HTTP ${listResponse.status}).`,
      );
    }
    const view = (await listResponse.json()) as ProjectApiKeysView;
    const current = (view.apiKeys ?? []).find((key) => key.id === existing.keyId);
    // Keys minted before newer capabilities (tasks, memory) existed are
    // replaced so the runner and agent integrations share one current credential.
    const capabilities = current?.capabilities ?? [];
    if (DESKTOP_DEVICE_KEY_CAPABILITIES.every((capability) => capabilities.includes(capability))) {
      return { ...existing, created: false };
    }
  }

  const name = deviceKeyName(deps.hostname ?? osHostname());
  const response = await deps.api(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name,
      capabilities: DESKTOP_DEVICE_KEY_CAPABILITIES,
      scope: 'org',
    }),
  });
  if (!response.ok) {
    throw new Error(`Could not create a key for ${organization.name} (HTTP ${response.status}).`);
  }
  const created = (await response.json()) as CreatedProjectApiKey;
  if (
    typeof created.secretKey !== 'string' ||
    !created.secretKey ||
    created.organizationId !== organization.id ||
    created.scope !== 'org' ||
    typeof created.id !== 'string' ||
    !created.id
  ) {
    if (typeof created.id === 'string' && created.id) {
      await deps
        .api(
          `/v1/organizations/${encodeURIComponent(organization.id)}/api-keys/${encodeURIComponent(created.id)}`,
          { method: 'DELETE' },
        )
        .catch(() => null);
    }
    throw new Error('Provon returned an invalid organization key.');
  }
  return { keyId: created.id, secret: created.secretKey, name, created: true };
}

function deviceKeyName(hostname: string): string {
  const cleaned = hostname.replace(/\s+/g, ' ').trim().slice(0, 48);
  return cleaned ? `Desktop Agent Hooks (${cleaned})` : 'Desktop Agent Hooks';
}

async function pruneUnusedKeys(deps: ConnectionDeps, activeOrganizationId: string): Promise<void> {
  const state = await deps.stateStore.read();
  const scan = await scanAgentStatuses(deps);
  const bound = boundOrganizations(scan, state);
  await reportDeviceAgentConnections(deps, scan, state);
  if (!bound.known) return;
  const nextKeys: Record<string, DeviceKeyRecord> = {};
  const revoked: { organizationId: string; key: DeviceKeyRecord }[] = [];
  let changed = false;
  for (const [organizationId, key] of Object.entries(state.keys)) {
    if (organizationId === activeOrganizationId || bound.organizations.has(organizationId)) {
      nextKeys[organizationId] = key;
      continue;
    }
    changed = true;
    revoked.push({ organizationId, key });
  }
  if (changed) {
    await deps.stateStore.write({
      ...state,
      keys: nextKeys,
    });
  }
  for (const { organizationId, key } of revoked) {
    await deps
      .api(
        `/v1/organizations/${encodeURIComponent(organizationId)}/api-keys/${encodeURIComponent(key.keyId)}`,
        { method: 'DELETE' },
      )
      .catch(() => null);
  }
}

async function syncProfileAndKeys(deps: ConnectionDeps, scan: AgentStatusScan): Promise<void> {
  const state = await deps.stateStore.read();
  const bound = boundOrganizations(scan, state);
  const currentProfile = await readActiveCliProfile(deps.cliConfigPath);

  let next: { organizationId: string } | null = null;
  if (bound.known) {
    if (currentProfile?.organizationId && bound.organizations.has(currentProfile.organizationId)) {
      next = { organizationId: currentProfile.organizationId };
    } else {
      const organizationId = [...bound.organizations].find((id) => Boolean(state.keys[id]));
      if (organizationId) next = { organizationId };
    }
  } else if (currentProfile?.organizationId) {
    next = { organizationId: currentProfile.organizationId };
  }

  if (next) {
    const key = state.keys[next.organizationId];
    const changed = next.organizationId !== currentProfile?.organizationId;
    if (key && changed) {
      await deps.cli(['auth', 'token', 'set', '--org', next.organizationId], {
        PROVON_API_KEY: key.secret,
        PROVON_API_URL: deps.apiOrigin,
      });
    }
  } else if (currentProfile) {
    await deps.cli(['auth', 'logout']);
  }

  await reportDeviceAgentConnections(deps, scan, state);
  if (!bound.known) return;
  const nextKeys: Record<string, DeviceKeyRecord> = {};
  const revoked: { organizationId: string; key: DeviceKeyRecord }[] = [];
  let changed = false;
  for (const [organizationId, key] of Object.entries(state.keys)) {
    if (organizationId === next?.organizationId || bound.organizations.has(organizationId)) {
      nextKeys[organizationId] = key;
      continue;
    }
    changed = true;
    revoked.push({ organizationId, key });
  }
  if (changed) {
    await deps.stateStore.write({
      ...state,
      keys: nextKeys,
    });
  }
  for (const { organizationId, key } of revoked) {
    await deps
      .api(
        `/v1/organizations/${encodeURIComponent(organizationId)}/api-keys/${encodeURIComponent(key.keyId)}`,
        { method: 'DELETE' },
      )
      .catch(() => null);
  }
}

function undiscoveredManagedEdition(scan: AgentStatusScan, state: AgentConnectionsState): boolean {
  // A custom edition may drop out of status entirely when Finder no longer sees
  // its env override. Its hooks and project key may still be in use.
  return Object.entries(state.editions).some(([id, editions]) => {
    const status = scan.statuses.find((agent) => agent.agent === id);
    return !status || editions.some((edition) => !editionEntry(status, edition));
  });
}

function boundOrganizations(
  scan: AgentStatusScan,
  state: AgentConnectionsState,
): {
  known: boolean;
  organizations: Set<string>;
} {
  const organizations = new Set<string>();
  let known = !scanError(scan) && !undiscoveredManagedEdition(scan, state);
  for (const agent of scan.statuses) {
    const installations = agent.editions?.length
      ? agent.editions
      : agent.profiles?.length
        ? agent.profiles
        : [agent];
    for (const installation of installations) {
      if (!installation.installed) continue;
      const organizationId = installation.binding?.orgId;
      if (organizationId) organizations.add(organizationId);
      else known = false;
    }
  }
  return { known, organizations };
}

async function readActiveCliProfile(
  configPath: string,
): Promise<{ organizationId: string | null } | null> {
  try {
    const parsed = JSON.parse(await readFile(configPath, 'utf8')) as {
      activeProfile?: unknown;
      profiles?: Record<string, { organizationId?: unknown }>;
    };
    const active = typeof parsed.activeProfile === 'string' ? parsed.activeProfile : 'default';
    const profile = parsed.profiles?.[active];
    if (!profile) return null;
    const organizationId =
      typeof profile.organizationId === 'string' && profile.organizationId
        ? profile.organizationId
        : null;
    return { organizationId };
  } catch {
    return null;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
