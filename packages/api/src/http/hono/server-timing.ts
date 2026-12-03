import type { Context, MiddlewareHandler } from 'hono';

interface ServerTimingMetric {
  name: string;
  durationMs: number;
  description?: string;
}

export interface ServerTimingStore {
  readonly startedAt: number;
  readonly metrics: ServerTimingMetric[];
}

declare module 'hono' {
  interface ContextVariableMap {
    serverTiming: ServerTimingStore;
  }
}

const MAX_METRICS = 16;
const MAX_DESCRIPTION_LENGTH = 120;
const TOKEN_NAME = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;

function nowMs(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

function normalizeName(name: string): string {
  return name.trim().replace(/[^A-Za-z0-9!#$%&'*+\-.^_`|~]/g, '_') || 'metric';
}

function normalizeDuration(durationMs: number): number {
  return Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
}

function normalizeDescription(description: string | undefined): string | undefined {
  if (!description) return undefined;
  const trimmed = description.trim().slice(0, MAX_DESCRIPTION_LENGTH);
  if (!trimmed) return undefined;
  return trimmed.replace(/["\\]/g, '\\$&');
}

/**
 * Adds a named duration to the current request's `Server-Timing` header. Routes
 * outside the middleware scope are ignored so instrumentation never becomes a
 * runtime dependency.
 */
export function recordServerTiming(
  c: Context,
  name: string,
  durationMs: number,
  description?: string,
): void {
  const store = c.get('serverTiming');
  if (!store) return;
  if (store.metrics.length >= MAX_METRICS) return;
  const metric: ServerTimingMetric = {
    name: TOKEN_NAME.test(name) ? name : normalizeName(name),
    durationMs: normalizeDuration(durationMs),
  };
  const normalizedDescription = normalizeDescription(description);
  if (normalizedDescription) metric.description = normalizedDescription;
  store.metrics.push(metric);
}

/** Measures one async operation and records it in the current request's timing. */
export async function measureServerTiming<T>(
  c: Context,
  name: string,
  operation: () => Promise<T>,
  description?: string,
): Promise<T> {
  const startedAt = nowMs();
  try {
    return await operation();
  } finally {
    recordServerTiming(c, name, nowMs() - startedAt, description);
  }
}

/** Current `Server-Timing` value, including the automatic total duration. */
export function serverTimingHeader(store: ServerTimingStore): string {
  const total = nowMs() - store.startedAt;
  const metrics =
    store.metrics.length > MAX_METRICS
      ? [...store.metrics]
          .sort((left, right) => right.durationMs - left.durationMs)
          .slice(0, MAX_METRICS)
      : store.metrics;
  return [
    `total;dur=${total.toFixed(1)}`,
    ...metrics.map((metric) => {
      const description = metric.description ? `;desc="${metric.description}"` : '';
      return `${metric.name};dur=${metric.durationMs.toFixed(1)}${description}`;
    }),
  ].join(', ');
}

/**
 * Shared API middleware. It opens a per-request timing scope and appends the
 * collected metrics to the response, including the total request duration.
 */
export function serverTimingMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const store: ServerTimingStore = { startedAt: nowMs(), metrics: [] };
    c.set('serverTiming', store);
    try {
      await next();
    } finally {
      c.header('Server-Timing', serverTimingHeader(store));
    }
  };
}
