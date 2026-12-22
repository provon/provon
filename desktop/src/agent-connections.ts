import { readFile } from 'node:fs/promises';
import { hostname as osHostname } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  CreatedProjectApiKey,
  ProjectApiKeysView,
  WorkspaceSummary,
} from '@provon/api/workbench/api-types';
import {
  snapshotFiles,
  restoreFiles,
  type ConnectionStateStore,
  type DeviceKeyRecord,
} from './connection-state.js';

export interface HookAgentStatus {
  agent: string;
  detected: boolean;
  guard: { installed: boolean; path: string | null };
  trace: { installed: boolean; path: string | null };
  binding?: { projectId: string; apiUrl: string | null } | null;
}

export interface DshProfileStatus {
  profile: string;
  bundleInstalled: boolean;
  keyConfigured: boolean;
  apiOrigin: string | null;
  projectId: string | null;
  mode: string | null;
  guardFailMode: string | null;
  configPath: string | null;
  manifestPath: string | null;
  lockfilePath: string | null;
}

export interface DshPluginStatus {
  detected: boolean;
  cliAvailable: boolean;
  profiles: string[];
  selectedProfile: string | null;
  bundleInstalled: boolean;
  keyConfigured: boolean;
  apiOrigin: string | null;
  projectId: string | null;
  mode: string | null;
  guardFailMode: string | null;
  profileStatuses: DshProfileStatus[];
}

export interface AgentProfileConnection {
  profile: string;
  installed: boolean;
  projectId: string | null;
  apiUrl: string | null;
}

export interface AgentConnection {
  agent: string;
  detected: boolean;
  installed: boolean;
  projectId: string | null;
  apiUrl: string | null;
  profile?: string | null;
  profiles?: AgentProfileConnection[];
}

export interface LocalAgentConnection {
  agent: string;
  projectId: string | null;
}

export interface WorkspaceProjectRef {
  id: string;
  slug: string;
  name: string;
  organizationId: string;
  organizationName: string | null;
}

export interface AgentConnectionsView {
  agents: AgentConnection[];
  project: WorkspaceProjectRef | null;
  projects: WorkspaceProjectRef[];
  workspaceError: string | null;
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
  projectRef: string;
  agents: readonly string[];
  /** Harness profile chosen for an agent, e.g. `deepseek-harness` → `web`. */
  profiles?: Record<string, string>;
}

export interface DisconnectAgentsInput {
  agents: readonly string[];
  projectRef?: string | null;
  profiles?: Record<string, string>;
}

interface HookStatusPayload {
  agents?: HookAgentStatus[];
}

interface PluginStatusPayload {
  dsh?: DshPluginStatus;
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
  projectId: string;
  apiUrl: string | null;
}

interface ManagedProfileStatus {
  profile: string;
  installed: boolean;
  binding: AgentBinding | null;
  bindingKnown: boolean;
  snapshotPaths: string[];
}

interface ManagedAgentStatus {
  agent: string;
  detected: boolean;
  installed: boolean;
  binding: AgentBinding | null;
  bindingKnown: boolean;
  snapshotPaths: string[];
  profiles?: ManagedProfileStatus[];
  selectedProfile?: string | null;
}

interface DisconnectTarget {
  status: ManagedAgentStatus;
  profile: string | null;
}

/**
 * Lists each supported agent together with the project its installed integration
 * actually points at (from `provon hook status` and `provon plugin status dsh`,
 * not the CLI profile).
 */
export async function listConnections(
  deps: ConnectionDeps,
  projectRef?: string | null,
): Promise<AgentConnectionsView> {
  const statuses = await fetchAgentStatuses(deps);
  const agents = statuses.map(toAgentConnection);
  let projects: WorkspaceProjectRef[] = [];
  let project: WorkspaceProjectRef | null = null;
  let workspaceError: string | null = null;
  let signedOut = false;
  try {
    const workspace = await fetchWorkspace(deps);
    projects = collectProjects(workspace);
    if (projectRef) {
      project =
        projects.find((entry) => entry.id === projectRef || entry.slug === projectRef) ?? null;
      if (!project) workspaceError = 'Open a project you can access to connect an agent.';
    }
  } catch (error) {
    if (error instanceof WorkspaceSignInRequiredError) signedOut = true;
    else workspaceError = errorMessage(error);
  }
  return { agents, project, projects, workspaceError, signedOut };
}

/**
 * Projects the installed local integrations from a full connections view so the
 * Workbench can preview them without loading the workspace.
 */
export function localAgentConnections(agents: readonly AgentConnection[]): LocalAgentConnection[] {
  return agents
    .filter((agent) => agent.installed)
    .map((agent) => ({ agent: agent.agent, projectId: agent.projectId }));
}

/** Lists the agents whose Provon integration is currently installed on this computer. */
export async function listLocalAgentConnections(
  deps: ConnectionDeps,
): Promise<LocalAgentConnection[]> {
  const statuses = await fetchAgentStatuses(deps);
  return localAgentConnections(statuses.map(toAgentConnection));
}

/**
 * Connects the selected agents to one cloud project.
 *
 * Local files (selected hook configs, dsh profile config, and the desktop CLI
 * profile) are snapshotted first. Any failure restores them and revokes a newly
 * created key, so a failed switch leaves the previous working connection
 * intact. Keys are reused per project and unreferenced desktop keys are revoked
 * after success.
 */
export async function connectAgents(
  deps: ConnectionDeps,
  input: ConnectAgentsInput,
): Promise<AgentConnectionsView> {
  const selected = normalizeAgents(input.agents);
  if (selected.length === 0) throw new Error('Select at least one agent to connect.');

  const workspace = await fetchWorkspace(deps);
  const project = findProject(workspace, input.projectRef);
  if (!project) throw new Error('Open a project you can access and try again.');

  const statuses = await fetchAgentStatuses(deps);
  const byAgent = new Map(statuses.map((entry) => [entry.agent, entry]));
  const chosenProfiles = new Map<string, string | null>();
  for (const agent of selected) {
    const entry = byAgent.get(agent);
    if (!entry) throw new Error(`Unknown agent: ${agent}.`);
    if (!entry.detected) throw new Error(`${agent} is not detected on this computer.`);
    if (entry.profiles) {
      chosenProfiles.set(agent, chooseProfile(entry, input.profiles?.[agent]));
    }
  }

  const snapshotPaths = new Set<string>([deps.cliConfigPath, deps.stateStore.filePath]);
  for (const agent of selected) {
    const entry = byAgent.get(agent)!;
    for (const path of snapshotPathsFor(entry, chosenProfiles.get(agent) ?? null)) {
      snapshotPaths.add(path);
    }
  }
  const snapshots = await snapshotFiles([...snapshotPaths]);

  const state = await deps.stateStore.read();
  const key = await resolveProjectKey(deps, project, state.keys[project.id]);
  const newlyInstalledDshProfiles: string[] = [];
  let installed = false;
  try {
    const installEnv = {
      PROVON_PROJECT_ID: project.id,
      PROVON_API_KEY: key.secret,
      PROVON_API_URL: deps.apiOrigin,
    };
    const hookAgents = selected.filter((agent) => !byAgent.get(agent)!.profiles);
    const dshAgents = selected.filter((agent) => Boolean(byAgent.get(agent)!.profiles));
    if (hookAgents.length > 0) {
      const result = await deps.cli<HookInstallPayload>(
        ['hook', 'install', '--agent', hookAgents.join(',')],
        installEnv,
      );
      if (result.skipped?.length || result.installed?.length !== hookAgents.length * 2) {
        throw new Error(
          'Some hooks could not be installed. Check the agent configuration and retry.',
        );
      }
    }
    for (const agent of dshAgents) {
      const entry = byAgent.get(agent)!;
      const profile = chosenProfiles.get(agent) ?? null;
      const result = await deps.cli<DshInstallPayload>(
        ['plugin', 'install', 'dsh', ...(profile ? ['--dsh-profile', profile] : [])],
        installEnv,
      );
      if (result?.installed && result.profile && !profileWasInstalled(entry, result.profile)) {
        newlyInstalledDshProfiles.push(result.profile);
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
      if (result.profile) chosenProfiles.set(agent, result.profile);
    }
    installed = true;
    await deps.cli(['auth', 'token', 'set', '--project', project.id], {
      PROVON_API_KEY: key.secret,
      PROVON_API_URL: deps.apiOrigin,
    });
    const nextProfiles = { ...state.profiles };
    for (const agent of dshAgents) {
      const profile = chosenProfiles.get(agent);
      if (profile) nextProfiles[agent] = [...new Set([...(nextProfiles[agent] ?? []), profile])];
    }
    await deps.stateStore.write({
      version: 1,
      keys: {
        ...state.keys,
        [project.id]: { keyId: key.keyId, secret: key.secret, name: key.name },
      },
      agents: [...new Set([...state.agents, ...selected])],
      profiles: nextProfiles,
    });
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const profile of newlyInstalledDshProfiles) {
      try {
        await deps.cli(['plugin', 'uninstall', 'dsh', '--dsh-profile', profile]);
      } catch (uninstallError) {
        rollbackErrors.push(
          `remove DeepSeek Harness plugin from ${profile}: ${errorMessage(uninstallError)}`,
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
          `/v1/projects/${encodeURIComponent(project.id)}/api-keys/${encodeURIComponent(key.keyId)}`,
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

  await pruneUnusedKeys(deps, project.id).catch((error) => {
    console.warn('[desktop] unused key cleanup failed', error);
  });
  return listConnections(deps, project.id);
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

  const statuses = await fetchAgentStatuses(deps);
  const byAgent = new Map(statuses.map((entry) => [entry.agent, entry]));
  const state = await deps.stateStore.read();
  const targets: DisconnectTarget[] = [];
  for (const agent of selected) {
    const entry = byAgent.get(agent);
    if (!entry) throw new Error(`Unknown agent: ${agent}.`);
    if (!entry.profiles) {
      if (entry.installed) targets.push({ status: entry, profile: null });
      continue;
    }
    const requested = normalizeProfile(input.profiles?.[agent]);
    let profileNames: string[];
    if (requested) {
      if (!entry.profiles.some((candidate) => candidate.profile === requested)) {
        throw new Error(`Unknown DeepSeek Harness profile: ${requested}.`);
      }
      profileNames = [requested];
    } else {
      const managed = (state.profiles[agent] ?? []).filter((profile) =>
        entry.profiles!.some((candidate) => candidate.profile === profile && candidate.installed),
      );
      if (managed.length > 0) profileNames = managed;
      else if (entry.selectedProfile) profileNames = [entry.selectedProfile];
      else profileNames = entry.profiles.map((candidate) => candidate.profile);
    }
    for (const profile of profileNames) {
      if (installedFor(entry, profile)) targets.push({ status: entry, profile });
    }
  }
  if (targets.length === 0) return listConnections(deps, input.projectRef ?? null);

  const snapshotPaths = new Set<string>([deps.cliConfigPath, deps.stateStore.filePath]);
  for (const target of targets) {
    for (const path of snapshotPathsFor(target.status, target.profile)) snapshotPaths.add(path);
  }
  const snapshots = await snapshotFiles([...snapshotPaths]);

  try {
    const hookAgents = targets
      .filter((target) => !target.status.profiles)
      .map((target) => target.status.agent);
    if (hookAgents.length > 0) {
      await deps.cli(['hook', 'uninstall', '--agent', hookAgents.join(',')]);
    }
    for (const target of targets.filter((entry) => Boolean(entry.status.profiles))) {
      await deps.cli([
        'plugin',
        'uninstall',
        'dsh',
        ...(target.profile ? ['--dsh-profile', target.profile] : []),
      ]);
    }
    const after = await fetchAgentStatuses(deps);
    const stillInstalled = targets.filter((target) => {
      const entry = after.find((candidate) => candidate.agent === target.status.agent);
      return !entry || installedFor(entry, target.profile);
    });
    if (stillInstalled.length > 0) {
      const labels = stillInstalled.map((target) =>
        target.profile ? `${target.status.agent} (${target.profile})` : target.status.agent,
      );
      throw new Error(`Could not remove the Provon integration for ${labels.join(', ')}.`);
    }
    await syncProfileAndKeys(deps, after);
    await forgetManagedAgents(deps, targets);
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

  return listConnections(deps, input.projectRef ?? null);
}

/**
 * Lists agents this app connected whose integrations are still installed,
 * without consulting the cloud API, so sign-out only disconnects what the
 * desktop app manages and leaves integrations installed from a terminal
 * untouched.
 */
export async function listDesktopManagedAgents(deps: ConnectionDeps): Promise<string[]> {
  const state = await deps.stateStore.read();
  if (state.agents.length === 0) return [];
  const statuses = await fetchAgentStatuses(deps);
  const byAgent = new Map(statuses.map((entry) => [entry.agent, entry]));
  return state.agents.filter((agent) => {
    const entry = byAgent.get(agent);
    if (!entry) return false;
    if (entry.profiles) {
      const managed = state.profiles[agent] ?? [];
      if (managed.length > 0) return managed.some((profile) => installedFor(entry, profile));
    }
    return entry.installed;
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
  const bound = boundProjects(await fetchAgentStatuses(deps));
  await deps.cli(['auth', 'logout']).catch((error) => {
    console.warn('[desktop] CLI profile cleanup failed', error);
  });
  const retainedKeys: Record<string, DeviceKeyRecord> = {};
  for (const [projectId, key] of Object.entries(state.keys)) {
    if (!bound.known || bound.projects.has(projectId)) {
      retainedKeys[projectId] = key;
      continue;
    }
    await deps
      .api(
        `/v1/projects/${encodeURIComponent(projectId)}/api-keys/${encodeURIComponent(key.keyId)}`,
        { method: 'DELETE' },
      )
      .catch((error) => {
        console.warn('[desktop] device key revocation failed', error);
      });
  }
  if (
    state.agents.length > 0 ||
    Object.keys(state.profiles).length > 0 ||
    Object.keys(state.keys).length !== Object.keys(retainedKeys).length
  ) {
    await deps.stateStore.write({
      version: 1,
      keys: retainedKeys,
      agents: [],
      profiles: {},
    });
  }
}

async function fetchAgentStatuses(deps: ConnectionDeps): Promise<ManagedAgentStatus[]> {
  const [hooks, plugins] = await Promise.all([
    deps.cli<HookStatusPayload>(['hook', 'status']),
    deps.cli<PluginStatusPayload>(['plugin', 'status', 'dsh']),
  ]);
  return [...hookStatuses(hooks), dshStatus(plugins.dsh)];
}

function hookStatuses(payload: HookStatusPayload): ManagedAgentStatus[] {
  return (payload.agents ?? []).map((entry) => ({
    agent: entry.agent,
    detected: entry.detected,
    installed: Boolean(entry.guard.installed || entry.trace.installed),
    binding: entry.binding ?? null,
    bindingKnown: entry.binding !== undefined,
    snapshotPaths: hookSnapshotPaths(entry.agent, [entry.guard.path, entry.trace.path]),
  }));
}

/**
 * Some hook integrations rewrite files beside the component config reported by
 * `provon hook status`. Codex keeps its hook trust hashes in `config.toml` next
 * to `hooks.json`, so a rollback that restores only `hooks.json` would leave
 * the previous commands untrusted.
 */
const HOOK_COMPANION_FILES: Record<string, (componentPath: string) => string[]> = {
  codex: (componentPath) => [join(dirname(componentPath), 'config.toml')],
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

function dshStatus(status: DshPluginStatus | undefined): ManagedAgentStatus {
  const profiles: ManagedProfileStatus[] = (status?.profileStatuses ?? []).map((entry) => ({
    profile: entry.profile,
    installed: entry.bundleInstalled,
    binding: entry.projectId ? { projectId: entry.projectId, apiUrl: entry.apiOrigin } : null,
    bindingKnown: true,
    snapshotPaths: [entry.configPath, entry.manifestPath, entry.lockfilePath].filter(
      (path): path is string => Boolean(path),
    ),
  }));
  const selected = selectProfile(profiles, status?.selectedProfile ?? null);
  const detected = status?.detected ?? (Boolean(status?.cliAvailable) || profiles.length > 0);
  if (selected) {
    return {
      agent: 'deepseek-harness',
      detected,
      installed: selected.installed,
      binding: selected.binding,
      bindingKnown: true,
      snapshotPaths: selected.snapshotPaths,
      profiles,
      selectedProfile: selected.profile,
    };
  }
  return {
    agent: 'deepseek-harness',
    detected,
    installed: Boolean(status?.bundleInstalled),
    binding: status?.projectId
      ? { projectId: status.projectId, apiUrl: status.apiOrigin ?? null }
      : null,
    bindingKnown: true,
    snapshotPaths: [],
    profiles,
    selectedProfile: null,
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

function profileEntry(
  status: ManagedAgentStatus,
  profile: string | null,
): ManagedProfileStatus | undefined {
  if (!status.profiles || status.profiles.length === 0) return undefined;
  if (profile) return status.profiles.find((entry) => entry.profile === profile);
  return status.profiles[0];
}

function installedFor(status: ManagedAgentStatus, profile: string | null): boolean {
  if (status.profiles) {
    if (status.profiles.length === 0) return status.installed;
    return Boolean(profileEntry(status, profile)?.installed);
  }
  return status.installed;
}

function profileWasInstalled(status: ManagedAgentStatus, profile: string): boolean {
  return Boolean(status.profiles?.find((entry) => entry.profile === profile)?.installed);
}

function snapshotPathsFor(status: ManagedAgentStatus, profile: string | null): string[] {
  if (status.profiles) return profileEntry(status, profile)?.snapshotPaths ?? [];
  return status.snapshotPaths;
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
  targets: readonly DisconnectTarget[],
): Promise<void> {
  const state = await deps.stateStore.read();
  const nextAgents = new Set(state.agents);
  const nextProfiles: Record<string, string[]> = {};
  for (const [agent, profiles] of Object.entries(state.profiles)) {
    nextProfiles[agent] = [...profiles];
  }
  let changed = false;
  for (const target of targets) {
    const agent = target.status.agent;
    if (target.status.profiles) {
      if (!target.profile) continue;
      const current = nextProfiles[agent] ?? [];
      const remaining = current.filter((profile) => profile !== target.profile);
      if (remaining.length === 0) {
        if (nextProfiles[agent]) {
          delete nextProfiles[agent];
          changed = true;
        }
        if (nextAgents.delete(agent)) changed = true;
      } else if (remaining.length !== current.length) {
        nextProfiles[agent] = remaining;
        changed = true;
      }
      continue;
    }
    if (nextAgents.delete(agent)) changed = true;
    if (nextProfiles[agent]) {
      delete nextProfiles[agent];
      changed = true;
    }
  }
  if (!changed) return;
  await deps.stateStore.write({
    ...state,
    agents: state.agents.filter((agent) => nextAgents.has(agent)),
    profiles: nextProfiles,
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
    detected: entry.detected,
    installed: entry.installed,
    projectId: entry.binding?.projectId ?? null,
    apiUrl: entry.binding?.apiUrl ?? null,
  };
  if (entry.profiles) {
    connection.profile = entry.selectedProfile ?? null;
    connection.profiles = entry.profiles.map((profile) => ({
      profile: profile.profile,
      installed: profile.installed,
      projectId: profile.binding?.projectId ?? null,
      apiUrl: profile.binding?.apiUrl ?? null,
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

function findProject(workspace: WorkspaceSummary, ref: string): WorkspaceProjectRef | null {
  const matches = collectProjects(workspace).filter(
    (project) => project.id === ref || project.slug === ref,
  );
  return matches.length === 1 ? matches[0]! : null;
}

function collectProjects(workspace: WorkspaceSummary): WorkspaceProjectRef[] {
  const organizations = new Map(
    (workspace.organizations ?? []).map((organization) => [organization.id, organization.name]),
  );
  return (workspace.projects ?? []).map((project) => ({
    id: project.id,
    slug: project.slug,
    name: project.name,
    organizationId: project.organizationId,
    organizationName: organizations.get(project.organizationId) ?? null,
  }));
}

async function resolveProjectKey(
  deps: ConnectionDeps,
  project: WorkspaceProjectRef,
  existing: DeviceKeyRecord | undefined,
): Promise<DeviceKeyRecord & { created: boolean }> {
  const endpoint = `/v1/projects/${encodeURIComponent(project.id)}/api-keys`;
  if (existing) {
    const listResponse = await deps.api(endpoint);
    if (listResponse.status === 401) {
      throw new WorkspaceSignInRequiredError();
    }
    if (!listResponse.ok) {
      throw new Error(
        `Could not verify the existing desktop key for ${project.name} (HTTP ${listResponse.status}).`,
      );
    }
    const view = (await listResponse.json()) as ProjectApiKeysView;
    if ((view.apiKeys ?? []).some((key) => key.id === existing.keyId)) {
      return { ...existing, created: false };
    }
  }

  const name = deviceKeyName(deps.hostname ?? osHostname());
  const response = await deps.api(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name,
      capabilities: ['guard:invoke', 'telemetry:ingest'],
    }),
  });
  if (!response.ok) {
    throw new Error(`Could not create a key for ${project.name} (HTTP ${response.status}).`);
  }
  const created = (await response.json()) as CreatedProjectApiKey;
  if (
    typeof created.secretKey !== 'string' ||
    !created.secretKey ||
    created.projectId !== project.id ||
    typeof created.id !== 'string' ||
    !created.id
  ) {
    if (typeof created.id === 'string' && created.id) {
      await deps
        .api(
          `/v1/projects/${encodeURIComponent(project.id)}/api-keys/${encodeURIComponent(created.id)}`,
          { method: 'DELETE' },
        )
        .catch(() => null);
    }
    throw new Error('Provon returned an invalid project key.');
  }
  return { keyId: created.id, secret: created.secretKey, name, created: true };
}

function deviceKeyName(hostname: string): string {
  const cleaned = hostname.replace(/\s+/g, ' ').trim().slice(0, 48);
  return cleaned ? `Desktop Agent Hooks (${cleaned})` : 'Desktop Agent Hooks';
}

async function pruneUnusedKeys(deps: ConnectionDeps, activeProjectId: string): Promise<void> {
  const statuses = await fetchAgentStatuses(deps);
  const bound = boundProjects(statuses);
  if (!bound.known) return;
  const state = await deps.stateStore.read();
  const nextKeys: Record<string, DeviceKeyRecord> = {};
  const revoked: DeviceKeyRecord[] = [];
  const revokedProjects: string[] = [];
  let changed = false;
  for (const [projectId, key] of Object.entries(state.keys)) {
    if (projectId === activeProjectId || bound.projects.has(projectId)) {
      nextKeys[projectId] = key;
      continue;
    }
    changed = true;
    revoked.push(key);
    revokedProjects.push(projectId);
  }
  if (changed) {
    await deps.stateStore.write({
      version: 1,
      keys: nextKeys,
      agents: state.agents,
      profiles: state.profiles,
    });
  }
  for (let index = 0; index < revoked.length; index += 1) {
    const projectId = revokedProjects[index]!;
    const key = revoked[index]!;
    await deps
      .api(
        `/v1/projects/${encodeURIComponent(projectId)}/api-keys/${encodeURIComponent(key.keyId)}`,
        { method: 'DELETE' },
      )
      .catch(() => null);
  }
}

async function syncProfileAndKeys(
  deps: ConnectionDeps,
  statuses: readonly ManagedAgentStatus[],
): Promise<void> {
  const bound = boundProjects(statuses);
  const state = await deps.stateStore.read();
  const currentProfileProject = await readActiveCliProject(deps.cliConfigPath);

  let nextProfileProject: string | null = null;
  if (bound.known) {
    if (currentProfileProject && bound.projects.has(currentProfileProject)) {
      nextProfileProject = currentProfileProject;
    } else {
      nextProfileProject = [...bound.projects].find((projectId) => state.keys[projectId]) ?? null;
    }
  } else {
    nextProfileProject = currentProfileProject;
  }

  if (nextProfileProject) {
    const key = state.keys[nextProfileProject];
    if (key && nextProfileProject !== currentProfileProject) {
      await deps.cli(['auth', 'token', 'set', '--project', nextProfileProject], {
        PROVON_API_KEY: key.secret,
        PROVON_API_URL: deps.apiOrigin,
      });
    }
  } else if (currentProfileProject) {
    await deps.cli(['auth', 'logout']);
  }

  if (!bound.known) return;
  const nextKeys: Record<string, DeviceKeyRecord> = {};
  const revoked: DeviceKeyRecord[] = [];
  const revokedProjects: string[] = [];
  let changed = false;
  for (const [projectId, key] of Object.entries(state.keys)) {
    if (projectId === nextProfileProject || bound.projects.has(projectId)) {
      nextKeys[projectId] = key;
      continue;
    }
    changed = true;
    revoked.push(key);
    revokedProjects.push(projectId);
  }
  if (changed) {
    await deps.stateStore.write({
      version: 1,
      keys: nextKeys,
      agents: state.agents,
      profiles: state.profiles,
    });
  }
  for (let index = 0; index < revoked.length; index += 1) {
    const projectId = revokedProjects[index]!;
    const key = revoked[index]!;
    await deps
      .api(
        `/v1/projects/${encodeURIComponent(projectId)}/api-keys/${encodeURIComponent(key.keyId)}`,
        { method: 'DELETE' },
      )
      .catch(() => null);
  }
}

function boundProjects(agents: readonly ManagedAgentStatus[]): {
  known: boolean;
  projects: Set<string>;
} {
  const projects = new Set<string>();
  let known = true;
  for (const agent of agents) {
    if (agent.profiles && agent.profiles.length > 0) {
      for (const profile of agent.profiles) {
        if (!profile.installed) continue;
        if (!profile.bindingKnown) {
          known = false;
          continue;
        }
        if (profile.binding?.projectId) projects.add(profile.binding.projectId);
      }
      continue;
    }
    if (!agent.installed) continue;
    if (!agent.bindingKnown) {
      known = false;
      continue;
    }
    if (agent.binding?.projectId) projects.add(agent.binding.projectId);
  }
  return { known, projects };
}

async function readActiveCliProject(configPath: string): Promise<string | null> {
  try {
    const parsed = JSON.parse(await readFile(configPath, 'utf8')) as {
      activeProfile?: unknown;
      profiles?: Record<string, { projectId?: unknown }>;
    };
    const active = typeof parsed.activeProfile === 'string' ? parsed.activeProfile : 'default';
    const projectId = parsed.profiles?.[active]?.projectId;
    return typeof projectId === 'string' && projectId ? projectId : null;
  } catch {
    return null;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
