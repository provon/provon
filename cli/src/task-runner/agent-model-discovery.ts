import type { AgentModelDiscovery } from '@provon/agent-catalog';
import { errorMessage } from '../cli-errors.js';
import type { DispatchableAgentAdapter, RunnerAgentModelOption } from './agents.js';
import { discoverClaudeModels } from './claude-models.js';
import { discoverCodexModels } from './codex-models.js';
import { runProbeProcess } from './probe-process.js';

const DEFAULT_MODEL_PROBE_TIMEOUT_MS = 15_000;
const VERSION_PROBE_TIMEOUT_MS = 5_000;
const MAX_DISCOVERED_MODELS = 64;
const MAX_DISCOVERED_EFFORTS = 16;

export interface AgentModelDiscoveryResult {
  models: RunnerAgentModelOption[];
  agentVersion: string | null;
  source: 'probe' | 'fallback';
  reason?: string;
}

export interface DiscoverAgentModelsInput {
  adapter: DispatchableAgentAdapter;
  command: string;
  /** The active launch profile's structured arguments, before adapter probe arguments. */
  baseArgs?: readonly string[];
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Ask the installed agent CLI which models it can run; fall back to the catalog list on any failure. */
export async function discoverAgentModels(
  input: DiscoverAgentModelsInput,
): Promise<AgentModelDiscoveryResult> {
  const { adapter, command, env } = input;
  const discovery = adapter.launch.modelDiscovery;
  if (discovery === 'none') {
    return {
      models: adapter.fallbackModels,
      agentVersion: null,
      source: 'fallback',
      reason: 'this agent does not list its models',
    };
  }
  const timeoutMs = input.timeoutMs ?? DEFAULT_MODEL_PROBE_TIMEOUT_MS;
  const [agentVersion, probe] = await Promise.all([
    readAgentCliVersion({
      command,
      ...(input.baseArgs ? { baseArgs: input.baseArgs } : {}),
      env,
      timeoutMs: Math.min(VERSION_PROBE_TIMEOUT_MS, timeoutMs),
      ...(input.signal ? { signal: input.signal } : {}),
    }).catch(() => null),
    probeAgentModels(discovery, {
      command,
      ...(input.baseArgs ? { baseArgs: input.baseArgs } : {}),
      env,
      timeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
    }).then(
      (models) => ({ ok: true as const, models }),
      (error: unknown) => ({ ok: false as const, reason: errorMessage(error) }),
    ),
  ]);
  if (!probe.ok) {
    return {
      models: adapter.fallbackModels,
      agentVersion,
      source: 'fallback',
      reason: probe.reason,
    };
  }
  const models = normalizeRunnerModels(probe.models);
  if (models.length === 0) {
    return {
      models: adapter.fallbackModels,
      agentVersion,
      source: 'fallback',
      reason: 'the agent listed no usable models',
    };
  }
  return { models, agentVersion, source: 'probe' };
}

/** Deduplicate and bound a discovered list to the runner capability limits. */
export function normalizeRunnerModels(
  models: readonly RunnerAgentModelOption[],
): RunnerAgentModelOption[] {
  const normalized: RunnerAgentModelOption[] = [];
  const seen = new Set<string>();
  for (const model of models) {
    const id = model.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const efforts: string[] = [];
    for (const raw of model.reasoning_efforts) {
      const effort = raw.trim();
      if (effort && !efforts.includes(effort)) efforts.push(effort);
      if (efforts.length >= MAX_DISCOVERED_EFFORTS) break;
    }
    normalized.push({
      id,
      label: model.label.trim() || id,
      reasoning_efforts: efforts,
    });
    if (normalized.length >= MAX_DISCOVERED_MODELS) break;
  }
  return normalized;
}

export function sameRunnerModels(
  left: readonly RunnerAgentModelOption[],
  right: readonly RunnerAgentModelOption[],
): boolean {
  return (
    left.length === right.length &&
    left.every((model, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        model.id === other.id &&
        model.label === other.label &&
        model.reasoning_efforts.length === other.reasoning_efforts.length &&
        model.reasoning_efforts.every(
          (effort, effortIndex) => effort === other.reasoning_efforts[effortIndex],
        )
      );
    })
  );
}

/** The first semantic version token in an agent CLI's `--version` output. */
export function parseAgentCliVersion(output: string): string | null {
  const match = /(?:^|[^\w.])v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(output);
  return match?.[1] ?? null;
}

export async function readAgentCliVersion(input: {
  command: string;
  baseArgs?: readonly string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<string | null> {
  const stdout = await runProbeProcess({
    command: input.command,
    args: [...(input.baseArgs ?? []), '--version'],
    env: input.env,
    timeoutMs: input.timeoutMs,
    maxOutputBytes: 64 * 1024,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return parseAgentCliVersion(stdout);
}

function probeAgentModels(
  discovery: Exclude<AgentModelDiscovery, 'none'>,
  input: {
    command: string;
    baseArgs?: readonly string[];
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    signal?: AbortSignal;
  },
): Promise<RunnerAgentModelOption[]> {
  switch (discovery) {
    case 'claude-control-request':
      return discoverClaudeModels(input);
    case 'codex-app-server':
      return discoverCodexModels(input);
  }
}
