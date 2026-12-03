/**
 * Wire-level time window for telemetry queries: relative presets, arbitrary
 * relative ranges (`Nm`/`Nh`/`Nd`), and absolute custom intervals encoded as
 * `"<startMs>-<endMs>"`. It is consumed by every query view that reads a
 * time-bounded slice of telemetry — dashboards, traces, conversation detail,
 * findings, knowledge, datasets, and diagnostics among them — which is why this
 * wire format lives here in the deployment-agnostic observability domain rather
 * than inside any one consumer. It carries no database or dashboard-widget
 * concerns; chart time buckets live under `dashboards/*`.
 */

export interface ResolvedTimeRange {
  startMs: number;
  endMs: number;
}

export interface TimeRangeBounds {
  startMs: number;
  endMs: number;
}

export type RelativeTimeRangeUnit = 'm' | 'h' | 'd';

export interface RelativeTimeRange {
  value: string;
  amount: number;
  unit: RelativeTimeRangeUnit;
  durationMs: number;
}

interface TimeRangePresetOption {
  value: string;
  label: string;
  shortLabel: string;
  durationMs: number;
}

export const timeRangePresets = [
  { value: '15m', label: 'Last 15 minutes', shortLabel: '15m', durationMs: 15 * 60 * 1000 },
  { value: '30m', label: 'Last 30 minutes', shortLabel: '30m', durationMs: 30 * 60 * 1000 },
  { value: '1h', label: 'Last 1 hour', shortLabel: '1h', durationMs: 60 * 60 * 1000 },
  { value: '3h', label: 'Last 3 hours', shortLabel: '3h', durationMs: 3 * 60 * 60 * 1000 },
  { value: '6h', label: 'Last 6 hours', shortLabel: '6h', durationMs: 6 * 60 * 60 * 1000 },
  { value: '12h', label: 'Last 12 hours', shortLabel: '12h', durationMs: 12 * 60 * 60 * 1000 },
  { value: '24h', label: 'Last 1 day', shortLabel: '1d', durationMs: 24 * 60 * 60 * 1000 },
  { value: '2d', label: 'Last 2 days', shortLabel: '2d', durationMs: 2 * 24 * 60 * 60 * 1000 },
  { value: '7d', label: 'Last 7 days', shortLabel: '7d', durationMs: 7 * 24 * 60 * 60 * 1000 },
  { value: '14d', label: 'Last 14 days', shortLabel: '14d', durationMs: 14 * 24 * 60 * 60 * 1000 },
  { value: '30d', label: 'Last 30 days', shortLabel: '30d', durationMs: 30 * 24 * 60 * 60 * 1000 },
  { value: '90d', label: 'Last 90 days', shortLabel: '90d', durationMs: 90 * 24 * 60 * 60 * 1000 },
] as const satisfies readonly TimeRangePresetOption[];

export type TimeRangePreset = (typeof timeRangePresets)[number]['value'];

export const TIME_RANGE_PRESET_MS: Record<TimeRangePreset, number> = Object.fromEntries(
  timeRangePresets.map((option) => [option.value, option.durationMs]),
) as Record<TimeRangePreset, number>;

export const defaultTimeRange = '24h' satisfies TimeRangePreset;

/**
 * Unbounded window. Unlike a relative preset it has no finite duration and no
 * fixed anchor: "all time" means the caller applies no time filter, and views
 * that need concrete bounds (e.g. a volume chart) resolve the window from the
 * data itself. Used by asset collections such as Datasets, where the natural
 * default is every record rather than a rolling recent window.
 */
export const allTimeRange = 'all';

const CUSTOM_TIME_RANGE_PATTERN = /^(\d+)-(\d+)$/;
const RELATIVE_TIME_RANGE_PATTERN = /^([1-9]\d*)([mhd])$/;
const RELATIVE_TIME_RANGE_UNIT_MS: Record<RelativeTimeRangeUnit, number> = {
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

function normalizePresetTimeRangeValue(value: string | null | undefined): TimeRangePreset | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return (
    timeRangePresets.find(
      (option) =>
        option.value.toLowerCase() === normalized || option.shortLabel.toLowerCase() === normalized,
    )?.value ?? null
  );
}

export function isCustomTimeRange(value: string | null | undefined): boolean {
  return typeof value === 'string' && CUSTOM_TIME_RANGE_PATTERN.test(value.trim());
}

export function isAllTimeRangeValue(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === allTimeRange;
}

export function encodeCustomTimeRange(startMs: number, endMs: number): string {
  const lo = Math.max(0, Math.floor(Math.min(startMs, endMs)));
  const hi = Math.max(0, Math.floor(Math.max(startMs, endMs)));
  return `${lo}-${hi}`;
}

export function parseCustomTimeRange(value: string | null | undefined): TimeRangeBounds | null {
  if (typeof value !== 'string') return null;
  const match = CUSTOM_TIME_RANGE_PATTERN.exec(value.trim());
  if (!match) return null;
  const a = Number(match[1]);
  const b = Number(match[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return { startMs: Math.min(a, b), endMs: Math.max(a, b) };
}

export function parseRelativeTimeRange(value: string | null | undefined): RelativeTimeRange | null {
  if (typeof value !== 'string') return null;
  const match = RELATIVE_TIME_RANGE_PATTERN.exec(value.trim().toLowerCase());
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2] as RelativeTimeRangeUnit;
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  const durationMs = amount * RELATIVE_TIME_RANGE_UNIT_MS[unit];
  if (!Number.isSafeInteger(durationMs)) return null;
  return { value: `${amount}${unit}`, amount, unit, durationMs };
}

/**
 * Resolves a wire-level range value into absolute bounds. Accepts both the
 * relative preset tokens (for example `6h`/`24h`/`7d`/`30d`), arbitrary
 * relative ranges with `m`/`h`/`d` units, and a custom interval encoded as
 * `"<startMs>-<endMs>"`.
 */
export function resolveTimeRange(
  value: string | null | undefined,
  nowMs = Date.now(),
): ResolvedTimeRange {
  // All time resolves to the maximal window. Callers that need a window matching
  // the actual data (chart bucketing) should resolve the data extent instead.
  if (isAllTimeRangeValue(value)) {
    return { startMs: 0, endMs: nowMs };
  }
  const custom = parseCustomTimeRange(value);
  if (custom) {
    return { startMs: custom.startMs, endMs: custom.endMs };
  }
  const relative = parseRelativeTimeRange(value);
  const resolvedRange = normalizePresetTimeRangeValue(value);
  const endMs = nowMs;
  if (resolvedRange) {
    return { startMs: endMs - TIME_RANGE_PRESET_MS[resolvedRange], endMs };
  }
  if (relative) {
    return { startMs: endMs - relative.durationMs, endMs };
  }
  return { startMs: endMs - TIME_RANGE_PRESET_MS[defaultTimeRange], endMs };
}

/**
 * Validates a wire-level range value, returning the normalized token. Custom
 * intervals and relative ranges are passed through; unknown tokens fall back to
 * `fallback`.
 */
export function normalizeTimeRangeValue(
  value: string | null | undefined,
  fallback: string = defaultTimeRange,
): string {
  if (isAllTimeRangeValue(value)) return allTimeRange;
  if (isCustomTimeRange(value)) return value!.trim();
  const preset = normalizePresetTimeRangeValue(value);
  if (preset) return preset;
  const relative = parseRelativeTimeRange(value);
  return relative?.value ?? fallback;
}

/**
 * Window size in milliseconds a range value spans, or null when the value
 * cannot be resolved. Custom intervals report `end - start`; presets and
 * arbitrary relative ranges report their fixed duration.
 */
export function getTimeRangeDurationMs(value: string | null | undefined): number | null {
  // All time has no finite duration; a null duration is treated as "fits any
  // limit" by the retention checks below.
  if (isAllTimeRangeValue(value)) return null;
  const custom = parseCustomTimeRange(value);
  if (custom) return custom.endMs - custom.startMs;
  const preset = normalizePresetTimeRangeValue(value);
  if (preset) return TIME_RANGE_PRESET_MS[preset];
  const relative = parseRelativeTimeRange(value);
  return relative?.durationMs ?? null;
}

/**
 * Whether a range fits within `maxDurationMs`. A null/undefined/non-positive
 * limit means the range is unrestricted (self-hosted, OSS, or plan not loaded).
 */
export function isTimeRangeWithinDurationLimit(
  value: string | null | undefined,
  maxDurationMs: number | null | undefined,
): boolean {
  if (maxDurationMs == null || !Number.isFinite(maxDurationMs) || maxDurationMs <= 0) return true;
  const duration = getTimeRangeDurationMs(value);
  return duration == null || duration <= maxDurationMs;
}

/**
 * Clamps a wire range value to the largest window allowed by `maxDurationMs`.
 * Custom intervals keep their end and pull the start forward; relative/preset
 * ranges map to the largest fitting preset (or a relative minute window). A
 * null/undefined/non-positive limit is a no-op apart from normalization.
 */
export function clampTimeRangeValueToDuration(
  value: string | null | undefined,
  maxDurationMs: number | null | undefined,
): string {
  // An explicit unbounded window is never rewritten to a finite preset.
  if (isAllTimeRangeValue(value)) return allTimeRange;

  if (maxDurationMs == null || !Number.isFinite(maxDurationMs) || maxDurationMs <= 0) {
    return normalizeTimeRangeValue(value);
  }

  const custom = parseCustomTimeRange(value);
  if (custom) {
    if (custom.endMs - custom.startMs <= maxDurationMs) {
      return encodeCustomTimeRange(custom.startMs, custom.endMs);
    }
    return encodeCustomTimeRange(custom.endMs - maxDurationMs, custom.endMs);
  }

  const duration = getTimeRangeDurationMs(value);
  if (duration == null || duration <= maxDurationMs) {
    return normalizeTimeRangeValue(value);
  }

  const largestFitting = [...timeRangePresets]
    .reverse()
    .find((option) => option.durationMs <= maxDurationMs);
  if (largestFitting) return largestFitting.value;

  const minutes = Math.max(1, Math.floor(maxDurationMs / (60 * 1000)));
  return `${minutes}m`;
}
