import type { RunnerAgentModelOption } from './agents.js';
import { runProbeProcess } from './probe-process.js';

const DEFAULT_TIMEOUT_MS = 15_000;

// `--print` stream-json needs `--verbose`; user settings keep project config from narrowing the list.
const CLAUDE_MODEL_LIST_ARGS = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--setting-sources',
  'user',
] as const;

// A control request reads the picker without sending a prompt turn to the model.
const CLAUDE_MODEL_LIST_STDIN = `${JSON.stringify({
  type: 'control_request',
  request_id: 'provon-model-discovery',
  request: { subtype: 'list_models' },
})}\n`;

export interface ClaudeModelProbeInput {
  command: string;
  baseArgs?: readonly string[];
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export async function discoverClaudeModels(
  input: ClaudeModelProbeInput,
): Promise<RunnerAgentModelOption[]> {
  const stdout = await runProbeProcess({
    command: input.command,
    args: [...(input.baseArgs ?? []), ...CLAUDE_MODEL_LIST_ARGS],
    env: input.env,
    stdin: CLAUDE_MODEL_LIST_STDIN,
    done: (output) => parseClaudeModelList(output).length > 0,
    timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const models = parseClaudeModelList(stdout);
  if (models.length === 0) throw new Error('claude listed no models');
  return models;
}

/** Reads the models a Claude Code CLI reports for `list_models` without a model turn. */
export function parseClaudeModelList(stdout: string): RunnerAgentModelOption[] {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.includes('control_response')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      continue;
    }
    const message = asRecord(parsed);
    if (!message || message['type'] !== 'control_response') continue;
    const response = asRecord(message['response']);
    if (!response || response['subtype'] !== 'success') continue;
    const payload = asRecord(response['response']);
    const entries = payload?.['models'];
    if (!Array.isArray(entries)) continue;
    const models: RunnerAgentModelOption[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      const row = asRecord(entry);
      if (!row || row['disabled'] === true) continue;
      const id = nonEmptyString(row['value']);
      if (!id || id === 'default' || seen.has(id)) continue;
      seen.add(id);
      models.push({
        id,
        label: nonEmptyString(row['displayName']) ?? id,
        reasoning_efforts: claudeEffortLevels(row),
      });
    }
    if (models.length > 0) return models;
  }
  return [];
}

function claudeEffortLevels(row: Record<string, unknown>): string[] {
  if (row['supportsEffort'] !== true) return [];
  const raw = row['supportedEffortLevels'];
  if (!Array.isArray(raw)) return [];
  const levels: string[] = [];
  for (const value of raw) {
    const level = nonEmptyString(value);
    if (level && !levels.includes(level)) levels.push(level);
  }
  return levels;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
