import type { Context } from 'hono';
import { resolveTimeRange } from '@provon/observability/time-range';
import type {
  TraceLevelFilter,
  TraceRangeBounds,
  TraceSearchType,
} from '@provon/observability/trace-summary/query-service';

/**
 * Query-string and route-parameter parsing for the trace endpoints.
 *
 * Filters use the existing structured filter decoder. Pagination cursors are
 * validated strictly.
 */

const TRACE_SEARCH_TYPES = new Set<TraceSearchType>([
  'trace-id',
  'span-id',
  'user-id',
  'conversation-id',
  'span-name',
  'operation-name',
  'content',
  'input',
  'output',
]);

const TRACE_LEVELS = new Set<TraceLevelFilter>(['ok', 'error', 'unknown']);

export function parseTraceSearchTypes(raw: string | undefined): TraceSearchType[] | undefined {
  if (!raw) return undefined;
  const parsed = raw
    .split(',')
    .map((value) => value.trim())
    .filter((value): value is TraceSearchType => TRACE_SEARCH_TYPES.has(value as TraceSearchType));
  return parsed.length > 0 ? parsed : undefined;
}

export function parseTraceLevels(raw: string | undefined): TraceLevelFilter[] | undefined {
  if (!raw) return undefined;
  const parsed = raw
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter((value): value is TraceLevelFilter => TRACE_LEVELS.has(value as TraceLevelFilter));
  return parsed.length > 0 ? [...new Set(parsed)] : undefined;
}

export function parseTraceRange(query: Record<string, string>): TraceRangeBounds {
  const resolved = resolveTimeRange(query['range']?.trim());
  return { startMs: resolved.startMs, endMs: resolved.endMs };
}

/** Picks a bucket width that keeps a range near 48 buckets. */
export function traceStatsBucketMs(range: TraceRangeBounds): number {
  const target = Math.max(1, (range.endMs - range.startMs) / 48);
  const intervals = [
    60_000,
    5 * 60_000,
    15 * 60_000,
    30 * 60_000,
    60 * 60_000,
    3 * 60 * 60_000,
    6 * 60 * 60_000,
    12 * 60 * 60_000,
    24 * 60 * 60_000,
    7 * 24 * 60 * 60_000,
    30 * 24 * 60 * 60_000,
  ];
  return intervals.find((interval) => interval >= target) ?? intervals.at(-1)!;
}

export function clampInt(
  raw: string | undefined,
  fallback: number,
  lo: number,
  hi: number,
): number {
  const parsed = raw === undefined ? fallback : Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(lo, Math.min(hi, Math.floor(parsed)));
}

/** Parses an optional epoch-millisecond hint; malformed values are ignored. */
export function parseOptionalEpochMs(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}

export function normalizeLimitOption(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

export function routeParam(c: Context, name: string): string | null {
  const value = c.req.param(name);
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function missingRouteParam(c: Context, name: string): Response {
  return c.json({ error: `${name} is required` }, 400);
}
