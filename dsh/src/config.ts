import os from 'node:os';
import path from 'node:path';
import Schema from '@deepseek-ai/schemastery';
import { MEMORY_DOCUMENT_FILENAME } from '@provon/memory';
import { normalizeApiOrigin, resolveOtelOrigin } from './endpoints.js';

export type ProtectionMode = 'observe' | 'protect';
export type TraceContent = 'full' | 'summary';
export type GuardFailMode = 'open' | 'closed';
/**
 * Memory delivery. `inject` loads and reconciles the workspace MEMORY.md and
 * enables baseline + per-turn recall; `off` disables all memory injection.
 */
export type MemoryMode = 'off' | 'inject';

/**
 * Plugin configuration. Every deployment-varying value is a field so it can be
 * changed in the profile patch or from the generated plugin settings page
 * without editing code.
 */
export interface Config {
  /** Provon API origin, e.g. `https://api.provon.dev` or a self-hosted origin. */
  apiOrigin: string;
  /** OTLP/HTTP trace origin; defaults to a value derived from `apiOrigin`. */
  otelOrigin?: string;
  /** Project API key. Prefer `apiKeyEnv` so the key stays out of the patch file. */
  apiKey?: string;
  /** Environment variable read when `apiKey` is absent. */
  apiKeyEnv: string;
  /** Project id override; otherwise discovered from the API key. */
  projectId?: string;
  /** Observe records decisions without blocking; protect enforces deny decisions. */
  mode: ProtectionMode;
  guardEnabled: boolean;
  traceEnabled: boolean;
  /** `summary` omits message text and tool arguments/results from spans, reducing content-based diagnosis coverage. */
  traceContent: TraceContent;
  /** Behavior when the decision API cannot be reached in protect mode. */
  guardFailMode: GuardFailMode;
  guardTimeoutMs: number;
  flushIntervalMs: number;
  /** Offline trace queue directory; defaults to `$DSH_HOME/provon/spool`. */
  spoolDir?: string;
  /** Workbench origin used for session links; defaults to `apiOrigin`. */
  workbenchUrl?: string;
  /** Memory delivery: file-first MEMORY.md baseline + per-turn recall, or off. */
  memoryMode: MemoryMode;
  /** Workspace memory document relative to the session cwd or an absolute path. */
  memoryFile: string;
}

export const Config: Schema<Config> = Schema.object({
  apiOrigin: Schema.string()
    .description('Provon API origin, for example https://api.provon.dev.')
    .default('https://api.provon.dev'),
  otelOrigin: Schema.string().description(
    'OTLP/HTTP trace origin; defaults to the API origin, or https://otel.provon.dev/v1 for the hosted API.',
  ),
  apiKey: Schema.string()
    .role('secret')
    .description('Project API key. Prefer apiKeyEnv so the key stays out of the profile patch.'),
  apiKeyEnv: Schema.string()
    .description('Environment variable read when apiKey is empty.')
    .default('PROVON_API_KEY'),
  projectId: Schema.string().description('Optional project override; discovered from the API key.'),
  mode: Schema.union(['observe', 'protect'] as const)
    .description('observe records decisions without blocking; protect enforces denials.')
    .default('protect'),
  guardEnabled: Schema.boolean().default(true),
  traceEnabled: Schema.boolean().default(true),
  traceContent: Schema.union(['full', 'summary'] as const)
    .description(
      'full includes message text and tool input/output; summary omits content and reduces argument/content diagnosis coverage.',
    )
    .default('full'),
  guardFailMode: Schema.union(['open', 'closed'] as const)
    .description('Behavior when the decision API is unreachable in protect mode.')
    .default('open'),
  guardTimeoutMs: Schema.number().min(500).max(30_000).step(1).default(8_000),
  flushIntervalMs: Schema.number().min(250).max(60_000).step(1).default(2_000),
  spoolDir: Schema.string().description('Offline trace queue; defaults to $DSH_HOME/provon/spool.'),
  workbenchUrl: Schema.string().description('Workbench origin for session links.'),
  memoryMode: Schema.union(['off', 'inject'] as const)
    .description('Memory delivery: inject the workspace MEMORY.md snapshot (with DB sync), or off.')
    .default('inject'),
  memoryFile: Schema.string()
    .description('Memory document path; relative to the session workspace, or absolute.')
    .default(MEMORY_DOCUMENT_FILENAME),
});

/** Config with environment fallbacks and derived paths applied. */
export interface ResolvedConfig extends Omit<
  Config,
  'apiKey' | 'otelOrigin' | 'projectId' | 'spoolDir' | 'workbenchUrl'
> {
  apiKey?: string;
  otelOrigin: string;
  projectId?: string;
  spoolDir: string;
  workbenchUrl: string;
}

export function resolveConfig(
  config: Config,
  env: Record<string, string | undefined> = process.env,
): ResolvedConfig {
  const apiKey = firstNonEmpty(config.apiKey, env[config.apiKeyEnv || 'PROVON_API_KEY']);
  const apiOrigin = normalizeApiOrigin(config.apiOrigin);
  return {
    ...config,
    apiOrigin,
    otelOrigin: resolveOtelOrigin(config.otelOrigin, apiOrigin),
    apiKey,
    projectId: config.projectId?.trim() || undefined,
    mode: config.mode === 'observe' ? 'observe' : 'protect',
    traceContent: config.traceContent === 'summary' ? 'summary' : 'full',
    guardFailMode: config.guardFailMode === 'closed' ? 'closed' : 'open',
    memoryMode: normalizeMemoryMode(config.memoryMode),
    memoryFile: config.memoryFile?.trim() || MEMORY_DOCUMENT_FILENAME,
    spoolDir: config.spoolDir?.trim() || path.join(dshHome(env), 'provon', 'spool'),
    workbenchUrl: config.workbenchUrl?.trim() || apiOrigin,
  };
}

function normalizeMemoryMode(value: unknown): MemoryMode {
  return value === 'off' ? 'off' : 'inject';
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

function dshHome(env: Record<string, string | undefined>): string {
  return env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh');
}
