// Runtime identity & config resolution for the trace entry. Reads the baked
// PROVON_TRACE_CONFIG env var (object or array of reporting targets), resolves
// api_url / otel_url / api_key / project_id, and provides the active-target
// context used by dispatch and the per-source handlers.

import { TASK_TRACE_CONFIG_ENV } from '@provon/observability/trace/task-telemetry';
import { CONFIG_ENV, type TraceConfigElement } from '../merge.js';
import { normalizeMemoryMode } from '../memory-mode.js';

export interface ResolvedTraceTarget {
  projectId: string;
  apiUrl: string;
  otelUrl: string;
  apiKey?: string;
  /** Trigger filters (OR): report only sessions matching ANY of these. */
  skill?: string[];
  skillKeyword?: string[];
  mcp?: string[];
  keyword?: string[];
  cli?: string[];
  repo?: string[];
  /** Hard session gate (AND): report only sessions in one of these dirs. */
  path?: string[];
  /** Report mode: coding / coding_write / in_repo / all. */
  mode?: string;
  /** Report level: summary / full. */
  reportLevel?: string;
  /** PreToolUse decision when the guard API cannot answer. */
  guardFailMode: 'open' | 'closed';
  /** Memory integration mode baked at install time. */
  memoryMode?: 'off' | 'inject';
  /** Disable switch. */
  disable?: boolean;
  /** Custom tags. */
  customTags?: Record<string, string | number | boolean>;
  customTagsFile?: string;
  customTagsScript?: string;
  /** Whether this target was added by --append (preserved across plain re-installs). */
  append?: boolean;
}

const DEFAULT_API_URL = 'https://api.provon.dev';
const DEFAULT_OTEL_URL = 'https://otel.provon.dev/v1';

function defaultOtelUrlForApiUrl(apiUrl: string): string {
  const normalized = apiUrl.replace(/\/+$/, '');
  if (normalized === DEFAULT_API_URL) return DEFAULT_OTEL_URL;
  return normalized.endsWith('/v1') ? normalized : `${normalized}/v1`;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.map((v) => String(v).trim()).filter(Boolean);
  return items.length ? items : undefined;
}

function resolveElement(el: TraceConfigElement): ResolvedTraceTarget {
  const apiUrl = String(el.api_url ?? el.apiUrl ?? DEFAULT_API_URL).trim() || DEFAULT_API_URL;
  return {
    projectId: String(el.project_id ?? el.projectId ?? ''),
    apiUrl,
    otelUrl:
      String(el.otel_url ?? el.otelUrl ?? defaultOtelUrlForApiUrl(apiUrl)).trim() ||
      defaultOtelUrlForApiUrl(apiUrl),
    apiKey: el.api_key ? String(el.api_key) : undefined,
    skill: stringArray(el.skill),
    skillKeyword: stringArray(el.skill_keyword ?? el.skillKeyword),
    mcp: stringArray(el.mcp),
    keyword: stringArray(el.keyword),
    cli: stringArray(el.cli),
    repo: stringArray(el.repo),
    path: stringArray(el.path),
    mode: el.mode ? String(el.mode) : undefined,
    reportLevel: el.report_level ? String(el.report_level) : undefined,
    guardFailMode:
      String(el.guard_fail_mode ?? el.guardFailMode ?? '')
        .trim()
        .toLowerCase() === 'closed'
        ? 'closed'
        : 'open',
    memoryMode: normalizeMemoryMode(
      typeof el.memory_mode === 'string'
        ? el.memory_mode
        : typeof el.memoryMode === 'string'
          ? el.memoryMode
          : undefined,
    ),
    disable: el.disable === '1' || el.disable === 1 || el.disable === true,
    customTags:
      el.custom_tags && typeof el.custom_tags === 'object'
        ? (el.custom_tags as Record<string, string | number | boolean>)
        : undefined,
    customTagsFile: el.custom_tags_file ? String(el.custom_tags_file) : undefined,
    customTagsScript: el.custom_tags_script ? String(el.custom_tags_script) : undefined,
    append: el.append === '1' || el.append === 1 || el.append === true,
  };
}

/**
 * Parse all reporting targets from the PROVON_TRACE_CONFIG env var.
 * Returns an empty array when the var is absent or unparseable.
 */
export function traceConfigElements(): ResolvedTraceTarget[] {
  return loadTraceConfig().targets;
}

export type TraceConfigLoad =
  | { status: 'absent'; targets: [] }
  | { status: 'invalid'; targets: [] }
  | { status: 'valid'; targets: ResolvedTraceTarget[] };

/**
 * Loads PROVON_TRACE_CONFIG while preserving why no targets are available.
 * `absent` means the hook was never configured; `invalid` means the variable
 * is present but unparsable or contains no usable target. Callers that must
 * fail closed can distinguish those from a valid config whose targets are all
 * explicitly disabled.
 */
export function loadTraceConfig(): TraceConfigLoad {
  // A task runner supplies PROVON_TASK_TRACE_CONFIG for the agent process it owns:
  // it wins over install-time PROVON_TRACE_CONFIG baked into hook commands or
  // extensions so dispatched work always reports to the task's own project and
  // runner key rather than stale installation-time targets.
  const raw = process.env[TASK_TRACE_CONFIG_ENV] || process.env[CONFIG_ENV];
  if (!raw) return { status: 'absent', targets: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 'invalid', targets: [] };
  }
  const elements = Array.isArray(parsed) ? parsed : [parsed];
  const records = elements.filter(
    (el): el is TraceConfigElement => el != null && typeof el === 'object' && !Array.isArray(el),
  );
  if (records.length === 0) return { status: 'invalid', targets: [] };
  return { status: 'valid', targets: records.map(resolveElement) };
}

/** Whether tracing is enabled for a given target (honors --disable and ERA_TRACE_DISABLE env). */
export function isTraceEnabled(target: ResolvedTraceTarget): boolean {
  if (process.env.PROVON_TRACE_DISABLE === '1') return false;
  if (target.disable) return false;
  return true;
}

/** Debug log to stderr (only when PROVON_TRACE_DEBUG=1). */
export function debugLog(message: string): void {
  if (process.env.PROVON_TRACE_DEBUG === '1') {
    process.stderr.write(`[provon-trace] ${message}\n`);
  }
}

/**
 * Run an async function with a specific trace target as the active context.
 * Used by dispatch for multi-target reporting: each target gets its own
 * resolution context.
 */
export async function withActiveTraceTarget<T>(
  target: ResolvedTraceTarget,
  fn: () => Promise<T>,
): Promise<T> {
  // Set env vars that the uploader and handlers may read.
  const prev = {
    apiUrl: process.env.PROVON_API_URL,
    otelUrl: process.env.PROVON_OTEL_URL,
    apiKey: process.env.PROVON_API_KEY,
    projectId: process.env.PROVON_PROJECT_ID,
  };
  process.env.PROVON_API_URL = target.apiUrl;
  process.env.PROVON_OTEL_URL = target.otelUrl;
  if (target.apiKey) process.env.PROVON_API_KEY = target.apiKey;
  process.env.PROVON_PROJECT_ID = target.projectId;
  try {
    return await fn();
  } finally {
    // Restore.
    if (prev.apiUrl === undefined) delete process.env.PROVON_API_URL;
    else process.env.PROVON_API_URL = prev.apiUrl;
    if (prev.otelUrl === undefined) delete process.env.PROVON_OTEL_URL;
    else process.env.PROVON_OTEL_URL = prev.otelUrl;
    if (prev.apiKey === undefined) delete process.env.PROVON_API_KEY;
    else process.env.PROVON_API_KEY = prev.apiKey;
    if (prev.projectId === undefined) delete process.env.PROVON_PROJECT_ID;
    else process.env.PROVON_PROJECT_ID = prev.projectId;
  }
}
