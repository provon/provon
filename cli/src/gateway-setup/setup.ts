import { homedir } from 'node:os';
import {
  backupFile,
  detectShellRc,
  maskSecrets,
  PROVON_KEY_PATTERN,
  readFileOrNull,
  shellQuote,
  upsertManagedBlock,
  writeConfigFile,
} from './config-files.js';
import { getAgentById, SUPPORTED_AGENT_IDS } from './agents/catalog.js';
import type { AgentPlan, CodingAgent, ConfigFormat, EnvExport, SetupContext } from './types.js';

export type ChangeStatus = 'create' | 'update' | 'unchanged' | 'error';

export interface PlannedChange {
  path: string;
  label: string;
  format: ConfigFormat;
  owners: string[];
  mode?: number;
  status: ChangeStatus;
  error?: string;
  /** File contents with the API key masked; null when the file does not exist. */
  current: string | null;
  next: string | null;
}

export interface AgentNote {
  id: string;
  displayName: string;
  notes: string[];
}

export interface SetupPlan {
  gatewayBaseUrl: string;
  anthropicBaseUrl: string;
  defaultModel: string;
  changes: PlannedChange[];
  shellRcPath?: string;
  envVars: string[];
  notes: AgentNote[];
}

export interface AppliedChange {
  path: string;
  label: string;
  owners: string[];
  action: 'created' | 'updated';
  backupPath?: string;
}

interface PendingChange {
  path: string;
  label: string;
  format: ConfigFormat;
  mode?: number;
  owner: string;
  transform(current: string | null): string;
}

interface RawChange {
  path: string;
  label: string;
  format: ConfigFormat;
  owners: string[];
  mode?: number;
  status: ChangeStatus;
  error?: string;
  current: string | null;
  next: string | null;
}

export function resolveHome(env: Record<string, string | undefined>): string {
  return env['HOME']?.trim() || homedir();
}

/** Validate requested ids, detect installed agents, and return the selected agents in catalog order. */
export async function selectAgents(input: {
  requestedIds: string[];
  includeUndetected: boolean;
  ctx: SetupContext;
}): Promise<{
  agents: CodingAgent[];
  detection: { id: string; displayName: string; detected: boolean }[];
}> {
  const requested = input.requestedIds.length > 0 ? input.requestedIds : SUPPORTED_AGENT_IDS;
  const detection: { id: string; displayName: string; detected: boolean }[] = [];
  const agents: CodingAgent[] = [];
  for (const id of requested) {
    const agent = getAgentById(id);
    if (!agent) {
      throw new Error(
        `Unknown agent '${id}'. Supported agents: ${SUPPORTED_AGENT_IDS.join(', ')}.`,
      );
    }
    const detected = await agent.detect(input.ctx);
    detection.push({ id: agent.id, displayName: agent.displayName, detected });
    // An explicitly named agent is always included; bare runs only touch installed ones
    // unless --all opts into writing configs for agents that are not on disk yet.
    if (detected || input.includeUndetected || input.requestedIds.length > 0) {
      agents.push(agent);
    }
  }
  return { agents, detection };
}

/**
 * Find a Provon project key a previous run stored, so re-runs reuse it instead
 * of minting and orphaning a fresh key. Scans the shell rc and every selected
 * agent's config file.
 */
export async function recoverStoredKey(input: {
  shellRcPath: string;
  agents: CodingAgent[];
  ctx: SetupContext;
}): Promise<string | undefined> {
  const paths = new Set<string>([input.shellRcPath]);
  for (const agent of input.agents) {
    paths.add(agent.configPath(input.ctx));
  }
  for (const path of paths) {
    const contents = await readFileOrNull(path);
    if (!contents) continue;
    const match = contents.match(PROVON_KEY_PATTERN);
    if (match && match[0]) return match[0];
  }
  return undefined;
}

function envBlockBody(exports: EnvExport[], fish: boolean): string {
  return exports
    .map((entry) =>
      fish
        ? `set -gx ${entry.name} '${entry.value.replace(/'/g, "\\'")}'`
        : `export ${entry.name}=${shellQuote(entry.value)}`,
    )
    .join('\n');
}

function collectPending(
  agentPlans: { agent: CodingAgent; plan: AgentPlan }[],
  shellRcPath: string | undefined,
): { pending: PendingChange[]; envExports: EnvExport[]; notes: AgentNote[] } {
  const pending: PendingChange[] = [];
  const envExports: EnvExport[] = [];
  const notes: AgentNote[] = [];

  for (const { agent, plan } of agentPlans) {
    for (const change of plan.fileChanges) {
      pending.push({ ...change, owner: agent.displayName });
    }
    for (const entry of plan.envExports) {
      if (!envExports.some((existing) => existing.name === entry.name)) {
        envExports.push(entry);
      }
    }
    if (plan.notes.length > 0) {
      notes.push({ id: agent.id, displayName: agent.displayName, notes: plan.notes });
    }
  }

  if (envExports.length > 0 && shellRcPath) {
    const fish = shellRcPath.endsWith('.fish');
    pending.push({
      path: shellRcPath,
      label: 'Shell environment',
      format: 'shell',
      owner: 'Environment',
      transform: (current) => upsertManagedBlock(current, envBlockBody(envExports, fish)),
    });
  }

  return { pending, envExports, notes };
}

async function buildRawPlan(
  agents: CodingAgent[],
  ctx: SetupContext,
  shellRcOverride?: string,
): Promise<{
  rawChanges: RawChange[];
  shellRcPath?: string;
  envVars: string[];
  notes: AgentNote[];
}> {
  const agentPlans = agents.map((agent) => ({ agent, plan: agent.buildPlan(ctx) }));
  const managesShellEnv = agentPlans.some(({ plan }) => plan.envExports.length > 0);
  let shellRcPath: string | undefined;
  if (managesShellEnv) {
    if (process.platform === 'win32' && !shellRcOverride) {
      shellRcPath = undefined;
    } else {
      shellRcPath = detectShellRc(ctx.home, ctx.env, shellRcOverride);
    }
  }

  const { pending, envExports, notes } = collectPending(agentPlans, shellRcPath);
  if (managesShellEnv && !shellRcPath) {
    notes.push({
      id: 'environment',
      displayName: 'Environment',
      notes: [
        `Automatic shell setup is not supported on Windows. Set ${envExports
          .map((entry) => entry.name)
          .join(', ')} in your environment.`,
      ],
    });
  }

  const byPath = new Map<
    string,
    {
      label: string;
      format: ConfigFormat;
      mode?: number;
      owners: string[];
      transforms: Array<(current: string | null) => string>;
    }
  >();
  for (const change of pending) {
    const entry = byPath.get(change.path) ?? {
      label: change.label,
      format: change.format,
      mode: change.mode,
      owners: [],
      transforms: [],
    };
    if (!entry.owners.includes(change.owner)) entry.owners.push(change.owner);
    if (change.mode !== undefined) {
      entry.mode = entry.mode === undefined ? change.mode : Math.min(entry.mode, change.mode);
    }
    entry.transforms.push(change.transform);
    byPath.set(change.path, entry);
  }

  const rawChanges: RawChange[] = [];
  for (const [path, entry] of byPath) {
    const current = await readFileOrNull(path);
    let next: string | null = null;
    let status: ChangeStatus;
    let error: string | undefined;
    try {
      let accumulated: string | null = current;
      for (const transform of entry.transforms) {
        accumulated = transform(accumulated);
      }
      next = accumulated;
      if (current === null) {
        status = 'create';
      } else if (accumulated === current) {
        status = 'unchanged';
      } else {
        status = 'update';
      }
    } catch (err) {
      status = 'error';
      error = err instanceof Error ? err.message : String(err);
    }
    rawChanges.push({
      path,
      label: entry.label,
      format: entry.format,
      owners: entry.owners,
      ...(entry.mode !== undefined ? { mode: entry.mode } : {}),
      status,
      ...(error ? { error } : {}),
      current,
      next,
    });
  }

  return {
    rawChanges,
    ...(shellRcPath ? { shellRcPath } : {}),
    envVars: envExports.map((entry) => entry.name),
    notes,
  };
}

/** Compute the plan with every current/next payload masked for JSON output. */
export async function buildSetupPlan(
  agents: CodingAgent[],
  ctx: SetupContext,
  shellRcOverride?: string,
): Promise<{ plan: SetupPlan; rawChanges: RawChange[] }> {
  const { rawChanges, shellRcPath, envVars, notes } = await buildRawPlan(
    agents,
    ctx,
    shellRcOverride,
  );
  const changes: PlannedChange[] = rawChanges.map((change) => ({
    path: change.path,
    label: change.label,
    format: change.format,
    owners: change.owners,
    ...(change.mode !== undefined ? { mode: change.mode } : {}),
    status: change.status,
    ...(change.error ? { error: change.error } : {}),
    current: change.current === null ? null : maskSecrets(change.current, [ctx.apiKey]),
    next: change.next === null ? null : maskSecrets(change.next, [ctx.apiKey]),
  }));
  return {
    rawChanges,
    plan: {
      gatewayBaseUrl: ctx.gatewayBaseUrl,
      anthropicBaseUrl: ctx.anthropicBaseUrl,
      defaultModel: ctx.defaultModel,
      changes,
      ...(shellRcPath ? { shellRcPath } : {}),
      envVars,
      notes,
    },
  };
}

/** Write create/update changes, backing up existing files first. Error changes are skipped. */
export async function applySetupPlan(
  rawChanges: RawChange[],
  options: { backup: boolean },
): Promise<AppliedChange[]> {
  const results: AppliedChange[] = [];
  for (const change of rawChanges) {
    if ((change.status !== 'create' && change.status !== 'update') || change.next === null) {
      continue;
    }
    let backupPath: string | undefined;
    const existed = change.status === 'update';
    if (options.backup && existed) {
      backupPath = await backupFile(change.path, change.mode);
    }
    await writeConfigFile(change.path, change.next, change.mode);
    results.push({
      path: change.path,
      label: change.label,
      owners: change.owners,
      action: existed ? 'updated' : 'created',
      ...(backupPath ? { backupPath } : {}),
    });
  }
  return results;
}
