import {
  clampTimeRangeValueToDuration,
  parseRelativeTimeRange,
  timeRangePresets,
} from '@provon/observability/time-range';

const CONSOLE_TIME_RANGE_VALUES = new Set(['15m', '1h', '24h', '7d', '30d']);

/**
 * The presets shown in the three telemetry consoles. The full catalog stays
 * available through the relative-range input; the menu only surfaces the
 * windows operators reach for routinely.
 */
export const consoleTimeRangePresets = timeRangePresets.filter((option) =>
  CONSOLE_TIME_RANGE_VALUES.has(option.value),
);

/**
 * A remembered relative time-window habit used by live telemetry views
 * (analysis: Dashboards, Traces, Findings; guardrail: the
 * Guardrail activity drawer). Only relative windows are remembered so a stale
 * absolute interval is never revived on a later visit.
 */
export type TimeRangePreferenceView = 'analysis' | 'guardrail';

interface TimeRangePreferenceScope {
  projectId: string;
  view: TimeRangePreferenceView;
}

const STORAGE_PREFIX = 'provon:time-range';
const DEFAULT_RANGE_PARAM_NAMES = ['range', 'from', 'to', 'start', 'end'] as const;

// Key namespaced by project and view so habits never leak across projects.
// Stored values are self-validated on read, so a stale/garbage entry is
// harmless and needs no schema version.
function storageKey(scope: TimeRangePreferenceScope): string {
  return [STORAGE_PREFIX, 'project', scope.projectId, scope.view].join(':');
}

/**
 * Whether a URL explicitly carries a time range. An explicit range always
 * wins over a remembered preference so shared links, deep links, and back/
 * forward navigation stay reproducible.
 */
export function hasExplicitTimeRange(
  searchParams: URLSearchParams,
  paramNames: readonly string[] = DEFAULT_RANGE_PARAM_NAMES,
): boolean {
  return paramNames.some((name) => {
    const value = searchParams.get(name);
    return typeof value === 'string' && value.trim().length > 0;
  });
}

/**
 * Read the remembered relative window for a view. The window is clamped to the
 * view's retention ceiling (omit/`null` for unrestricted). Returns null when
 * nothing valid is stored (or storage is unavailable), so the caller falls
 * back to its own default window.
 */
export function readTimeRangePreference(
  scope: TimeRangePreferenceScope,
  maxDurationMs?: number | null,
): string | null {
  if (typeof localStorage === 'undefined') return null;
  let stored: string | null;
  try {
    stored = localStorage.getItem(storageKey(scope));
  } catch {
    return null;
  }
  if (stored == null) return null;

  const relative = parseRelativeTimeRange(stored);
  if (!relative) return null;
  return clampTimeRangeValueToDuration(relative.value, maxDurationMs ?? null);
}

/**
 * Remember a relative window the user explicitly selected. Absolute windows
 * are not persisted so a later visit never reopens a stale interval.
 */
export function persistTimeRangePreference(scope: TimeRangePreferenceScope, value: string): void {
  if (typeof localStorage === 'undefined') return;

  const relative = parseRelativeTimeRange(value);
  if (!relative) return;
  try {
    localStorage.setItem(storageKey(scope), relative.value);
  } catch {
    // Persistence is best-effort; the in-memory window still applies.
  }
}
