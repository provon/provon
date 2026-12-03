/**
 * Shared policy for conversation backfill/historical-scan dialogs.
 *
 * Diagnostic rules enqueue the same domain-neutral analysis backfill
 * (startMs/endMs/maxConversations); this module keeps the presets,
 * validation, and labelling identical.
 */

export type BackfillRangePreset = '24h' | '7d' | '30d' | '90d' | 'all' | 'custom';

export interface BackfillRangeOption {
  value: Exclude<BackfillRangePreset, 'custom'>;
  label: string;
  /** Look-back duration in ms, or null for an all-time sweep (startMs = 0). */
  durationMs: number | null;
}

export const BACKFILL_RANGE_OPTIONS: readonly BackfillRangeOption[] = [
  { value: '24h', label: 'Last 24 hours', durationMs: 24 * 60 * 60 * 1000 },
  { value: '7d', label: 'Last 7 days', durationMs: 7 * 24 * 60 * 60 * 1000 },
  { value: '30d', label: 'Last 30 days', durationMs: 30 * 24 * 60 * 60 * 1000 },
  { value: '90d', label: 'Last 90 days', durationMs: 90 * 24 * 60 * 60 * 1000 },
  { value: 'all', label: 'All time', durationMs: null },
];

export const CUSTOM_BACKFILL_RANGE: BackfillRangePreset = 'custom';
export const DEFAULT_BACKFILL_RANGE: BackfillRangePreset = '30d';

// Mirrors the server-side bounds enforced by the analysis backfill APIs.
export const DEFAULT_BACKFILL_MAX_CONVERSATIONS = 10_000;
export const MAX_BACKFILL_MAX_CONVERSATIONS = 100_000;

// A custom "to" timestamp may lag the clock by rounding to the minute.
const FUTURE_WINDOW_TOLERANCE_MS = 60 * 1000;

export interface ResolvedBackfillWindow {
  startMs: number;
  endMs: number;
  /** Human-readable description of the chosen window for toasts/summaries. */
  rangeLabel: string;
}

export type BackfillWindowResult =
  | { ok: true; window: ResolvedBackfillWindow }
  | { ok: false; error: string };

function backfillRangeOption(preset: BackfillRangePreset): BackfillRangeOption | null {
  return BACKFILL_RANGE_OPTIONS.find((option) => option.value === preset) ?? null;
}

/** Format an epoch-ms timestamp for a `datetime-local` input in local time. */
export function toDateTimeLocalValue(timeMs: number): string {
  const date = new Date(timeMs);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

const windowLabelFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatBackfillWindowLabel(startMs: number, endMs: number): string {
  return `${windowLabelFormatter.format(startMs)} – ${windowLabelFormatter.format(endMs)}`;
}

/**
 * Resolve the dialog selection into an absolute [startMs, endMs] window.
 * Preset windows end at `now`; "All time" starts at the epoch. Custom windows
 * come from `datetime-local` inputs and are validated against the clock.
 */
export function resolveBackfillWindow(input: {
  preset: BackfillRangePreset;
  customStart?: string;
  customEnd?: string;
  now?: number;
}): BackfillWindowResult {
  const now = input.now ?? Date.now();
  const option = backfillRangeOption(input.preset);

  if (option) {
    const endMs = now;
    const startMs = option.durationMs === null ? 0 : endMs - option.durationMs;
    return { ok: true, window: { startMs, endMs, rangeLabel: option.label } };
  }

  const startMs = input.customStart ? Date.parse(input.customStart) : Number.NaN;
  const endMs = input.customEnd ? Date.parse(input.customEnd) : Number.NaN;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { ok: false, error: 'Choose a valid start and end date and time.' };
  }
  if (startMs >= endMs) {
    return { ok: false, error: 'Start must be before end.' };
  }
  if (endMs > now + FUTURE_WINDOW_TOLERANCE_MS) {
    return { ok: false, error: 'End cannot be in the future.' };
  }
  return {
    ok: true,
    window: { startMs, endMs, rangeLabel: formatBackfillWindowLabel(startMs, endMs) },
  };
}

export type BackfillBudgetResult = { ok: true; value: number } | { ok: false; error: string };

/** Validate the conversation-cap input against the same bounds as the API. */
export function normalizeBackfillBudget(raw: string | number): BackfillBudgetResult {
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(value)) {
    return { ok: false, error: 'Enter a whole number of conversations.' };
  }
  if (value < 1) {
    return { ok: false, error: 'Scan at least one conversation.' };
  }
  if (value > MAX_BACKFILL_MAX_CONVERSATIONS) {
    return {
      ok: false,
      error: `Scan at most ${MAX_BACKFILL_MAX_CONVERSATIONS.toLocaleString()} conversations.`,
    };
  }
  return { ok: true, value };
}
